/** Browser layer: puppeteer-core and axe-core come from the HOST checkout (no dependency here). */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { childEnv } from "./preview-pure.mjs";
import { findChrome } from "./host.mjs";

export const VIEWPORT = { width: 1280, height: 800 };
const NAV_TIMEOUT = 60_000;
const SETTLE_TIMEOUT = 30_000;
const CONTENT_TIMEOUT = 15_000;

export async function launchBrowser(hostDir) {
  const puppeteer = createRequire(path.join(hostDir, "package.json"))("puppeteer-core");
  const executablePath = await findChrome(hostDir);
  if (!executablePath) throw new Error("No Chrome/Chromium found. Set CHROME_PATH or run: npm run plugin:doctor");
  return puppeteer.launch({ env: childEnv(), executablePath, headless: true, args: ["--no-sandbox"], defaultViewport: VIEWPORT });
}

/** The host's real theme mechanism: the appearance setting (server-rendered on next load). */
export async function setTheme(api, mode) {
  const { themes } = await api.get("/api/themes");
  const theme = (mode === "dark" ? themes.find((t) => t.id === "default" && t.mode === "dark") : null) ?? themes.find((t) => t.mode === mode);
  if (!theme) throw new Error(`Host has no ${mode} theme`);
  await api.put("/api/settings/appearance", { theme: theme.id });
  return theme.id;
}

/** Collects what a page emitted through the host's own collector (shared noise list, off-origin navigation check). */
export function watchPage(page, hostCheck, origin) {
  const seen = { consoleErrors: [], pageErrors: [], failedRequests: [], badResponses: [], ignored: [] };
  hostCheck.collectPageIssues(page, seen, { ignore: [...hostCheck.KNOWN_NOISE], origin });
  return seen;
}

/** In-app error texts (e.g. "Plugin Error") on the page, described by the host's own helper. */
export async function inAppErrors(page, hostCheck) {
  const hits = await page.evaluate(hostCheck.findInAppErrors, hostCheck.IN_APP_ERROR_TEXT);
  return hits.map((hit) => hostCheck.describeInAppError(hit, page.url()));
}

const idle = (page) => page.waitForNetworkIdle({ idleTime: 800, concurrency: 2, timeout: SETTLE_TIMEOUT }).catch(() => undefined);

/** Navigate to a surface and wait for a ready condition (declared selector, or settled network). */
export async function openSurface(page, surface, pluginId) {
  const res = await page.goto(surface.url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
  await idle(page);
  if (surface.kind === "settings") {
    // The host's listener mounts after hydration: re-dispatch until the dialog is there.
    await page.waitForFunction((id) => {
      if (document.querySelector('[role="dialog"]')) return true;
      window.dispatchEvent(new CustomEvent("lh:open-plugin-settings", { detail: id }));
      return false;
    }, { polling: 500, timeout: SETTLE_TIMEOUT }, pluginId);
    await idle(page);
  }
  if (surface.ready) await page.waitForSelector(surface.ready, { visible: true, timeout: SETTLE_TIMEOUT });
  await page.evaluate(() => document.fonts?.ready);
  return res;
}

export async function screenshot(page, dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/**
 * Proof that the page shows the PLUGIN's content, not just a healthy host page. Returns {status: "PASS"|"FAIL"|"SKIPPED", detail}.
 * Every host mount (PluginManager.mount) appends ONE private empty <div> slot to the plugin's container before calling the
 * plugin, and the plugin renders inside that slot: the slot itself never counts, its content does.
 *   mode      children of [data-testid=workspace-container] (the slots) hold content
 *   view      the slots of the view's mount point hold content
 *   settings  a callback mount: the slots of the "<name> settings" mount point hold content; a declarative schema: the host
 *             renders its rows ([data-plugin-setting]) straight into the dialog, there is no slot
 * Any surface with a declared `ready` selector is proven by that selector (openSurface already waited for it); a route
 * without `ready` cannot be proven.
 */
export async function pluginContent(page, surface, pluginName) {
  if (surface.ready) return { status: "PASS", detail: `declared ready selector visible: ${surface.ready}` };
  const probe = {
    mode: () => {
      const el = document.querySelector('[data-testid="workspace-container"]');
      const filled = (slot) => {
        const shown = (n) => n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && n.getClientRects().length > 0;
        return shown(slot) && ((slot.innerText ?? "").trim() !== "" || [...slot.querySelectorAll("*")].some((n) => shown(n) && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0));
      };
      return el && [...el.children].some(filled) ? "" : "the mode workspace container has no plugin content (the mode renderer rendered nothing, or it threw)";
    },
    view: () => {
      const mount = document.querySelector("[data-plugin-view-scroll] > div[aria-label]");
      const filled = (slot) => {
        const shown = (n) => n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && n.getClientRects().length > 0;
        return shown(slot) && ((slot.innerText ?? "").trim() !== "" || [...slot.querySelectorAll("*")].some((n) => shown(n) && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0));
      };
      return mount && [...mount.children].some(filled) ? "" : "the plugin view mount point is empty (the view did not render anything, or it threw)";
    },
    settings: (name) => {
      const row = document.querySelector('[role="dialog"] [data-plugin-setting]');
      if (row?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return "";
      const mount = [...document.querySelectorAll('[role="dialog"] div[aria-label]')].find((n) => n.getAttribute("aria-label") === `${name} settings`);
      const filled = (slot) => {
        const shown = (n) => n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && n.getClientRects().length > 0;
        return shown(slot) && ((slot.innerText ?? "").trim() !== "" || [...slot.querySelectorAll("*")].some((n) => shown(n) && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0));
      };
      return mount && [...mount.children].some(filled) ? "" : "the plugin settings page is empty (no schema rows and nothing rendered by the callback, or it threw)";
    },
  }[surface.kind];
  if (!probe) return { status: "SKIPPED", detail: `${surface.kind} surface has no "ready" selector: plugin content cannot be told apart from host UI` };
  // Hosts mount plugin content after hydration ("Loading workspace..."): poll, then report the last problem.
  await page.waitForFunction((fn, name) => !new Function(`return (${fn})`)()(name), { polling: 250, timeout: CONTENT_TIMEOUT }, probe.toString(), pluginName).catch(() => undefined);
  const problem = await page.evaluate(probe, pluginName);
  return problem ? { status: "FAIL", detail: problem } : { status: "PASS", detail: `${surface.kind} content rendered` };
}
