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
/** The host runs `next dev`: the first visit of a route compiles it (minutes on a cold macOS runner). */
export const COLD_TIMEOUT = 180_000;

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

const idle = (page, timeout) => page.waitForNetworkIdle({ idleTime: 800, concurrency: 2, timeout }).catch(() => undefined);

/** Navigate to a surface and wait for a ready condition (declared selector, or settled network). */
export async function openSurface(page, surface, pluginId, settle = SETTLE_TIMEOUT) {
  const res = await page.goto(surface.url, { waitUntil: "domcontentloaded", timeout: Math.max(NAV_TIMEOUT, settle) });
  await idle(page, settle);
  if (surface.kind === "settings") {
    // The host's listener mounts after hydration: re-dispatch until the dialog is there.
    await page.waitForFunction((id) => {
      if (document.querySelector('[role="dialog"]')) return true;
      window.dispatchEvent(new CustomEvent("lh:open-plugin-settings", { detail: id }));
      return false;
    }, { polling: 500, timeout: settle }, pluginId);
    await idle(page, settle);
  }
  if (surface.ready) await page.waitForSelector(surface.ready, { visible: true, timeout: settle });
  await page.evaluate(() => document.fonts?.ready);
  return res;
}

/** Visit a surface once with the cold-compile budget so the measured visits see a warm host. Failures are left to the real checks. */
export async function warmUpSurface(page, surface, pluginId) {
  await openSurface(page, surface, pluginId, COLD_TIMEOUT).catch(() => undefined);
}

export async function screenshot(page, dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/**
 * Runs in the page. True when `el` is really on screen (not display/visibility hidden, not opacity 0 itself or via an ancestor,
 * non-zero size) and, unless `self`, holds content: its own text, or a shown non-empty-size descendant. Text only counts from shown elements.
 */
function filledIn(el, self = false) {
  const shown = (n) => {
    const r = n.getBoundingClientRect();
    return n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && n.getClientRects().length > 0 && r.width > 0 && r.height > 0;
  };
  if (!shown(el)) return false;
  if (self) return true;
  const ownText = (n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim() !== "");
  return ownText(el) || [...el.querySelectorAll("*")].some((n) => shown(n));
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
  const run = (fn, ...args) => page.evaluate((src, filledSrc, ...a) => new Function(`return (${src})`)()(...a, new Function(`return (${filledSrc})`)()), fn.toString(), filledIn.toString(), ...args);
  if (surface.ready) {
    const shown = await run((sel, filled) => [...document.querySelectorAll(sel)].some((n) => filled(n, true)), surface.ready);
    return shown
      ? { status: "PASS", detail: `declared ready selector visible: ${surface.ready}` }
      : { status: "FAIL", detail: `declared ready selector matches nothing visible (hidden, transparent or zero-size): ${surface.ready}` };
  }
  const probe = {
    mode: (_name, filled) => {
      const el = document.querySelector('[data-testid="workspace-container"]');
      return el && [...el.children].some((s) => filled(s)) ? "" : "the mode workspace container has no plugin content (the mode renderer rendered nothing, or it threw)";
    },
    view: (_name, filled) => {
      const mount = document.querySelector("[data-plugin-view-scroll] > div[aria-label]");
      return mount && [...mount.children].some((s) => filled(s)) ? "" : "the plugin view mount point is empty (the view did not render anything, or it threw)";
    },
    settings: (name, filled) => {
      const row = document.querySelector('[role="dialog"] [data-plugin-setting]');
      if (row?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return "";
      const mount = [...document.querySelectorAll('[role="dialog"] div[aria-label]')].find((n) => n.getAttribute("aria-label") === `${name} settings`);
      return mount && [...mount.children].some((s) => filled(s)) ? "" : "the plugin settings page is empty (no schema rows and nothing rendered by the callback, or it threw)";
    },
  }[surface.kind];
  if (!probe) return { status: "SKIPPED", detail: `${surface.kind} surface has no "ready" selector: plugin content cannot be told apart from host UI` };
  // Hosts mount plugin content after hydration ("Loading workspace..."): poll, then report the last problem.
  await page.waitForFunction((fn, filledSrc, name) => !new Function(`return (${fn})`)()(name, new Function(`return (${filledSrc})`)()), { polling: 250, timeout: CONTENT_TIMEOUT }, probe.toString(), filledIn.toString(), pluginName).catch(() => undefined);
  const problem = await run(probe, pluginName);
  return problem ? { status: "FAIL", detail: problem } : { status: "PASS", detail: `${surface.kind} content rendered` };
}
