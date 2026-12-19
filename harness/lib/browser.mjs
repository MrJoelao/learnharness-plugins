/** Browser layer: puppeteer-core and axe-core come from the HOST checkout (no dependency here). */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { findChrome } from "./host.mjs";

export const VIEWPORT = { width: 1280, height: 800 };
const NAV_TIMEOUT = 60_000;
const SETTLE_TIMEOUT = 30_000;
const CONTENT_TIMEOUT = 15_000;

export async function launchBrowser(hostDir) {
  const puppeteer = createRequire(path.join(hostDir, "package.json"))("puppeteer-core");
  const executablePath = await findChrome(hostDir);
  if (!executablePath) throw new Error("No Chrome/Chromium found. Set CHROME_PATH or run: npm run plugin:doctor");
  return puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox"], defaultViewport: VIEWPORT });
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
  if (surface.ready) await page.waitForSelector(surface.ready, { timeout: SETTLE_TIMEOUT });
  await page.evaluate(() => document.fonts?.ready);
  return res;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

/**
 * Keyboard smoke. The host disables Tab navigation by design (components/keyboard-shortcuts.tsx), so Tab is
 * not asserted; instead focus must land on a visible control and stay there (no focus stealing, no trap
 * that bounces it back to the body) after a key press that is harmless everywhere (Shift).
 */
export async function keyboardSmoke(page) {
  const target = await page.evaluate((selector) => {
    const el = [...document.querySelectorAll(selector)].find((n) => n instanceof HTMLElement && n.offsetParent !== null);
    el?.focus();
    return el ? { count: document.querySelectorAll(selector).length } : null;
  }, FOCUSABLE);
  if (!target) return { ok: false, detail: "no visible focusable element on the surface" };
  await page.keyboard.press("Shift");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const held = await page.evaluate((selector) => document.activeElement instanceof HTMLElement && document.activeElement.matches(selector), FOCUSABLE);
  return held ? { ok: true, detail: `focus landed and held (${target.count} focusable in DOM)` } : { ok: false, detail: "focus did not stay on the focused control" };
}

export async function runAxe(page, hostDir) {
  await page.addScriptTag({ path: path.join(hostDir, "node_modules", "axe-core", "axe.min.js") });
  const result = await page.evaluate(() => window.axe.run(document));
  return result.violations.map((v) => ({ id: v.id, impact: v.impact ?? "unknown", help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }));
}

export async function screenshot(page, dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/**
 * Proof that the page shows the PLUGIN's content, not just a healthy host page. Returns {status: "PASS"|"FAIL"|"SKIPPED", detail}.
 * mode: the host's workspace container has mounted children; view: the plugin view body has content beyond
 * alerts/status; settings: the settings dialog names the plugin; any surface with a declared `ready` selector
 * is proven by that selector (openSurface already waited for it); a route without `ready` cannot be proven.
 */
export async function pluginContent(page, surface, pluginName) {
  if (surface.ready) return { status: "PASS", detail: `declared ready selector present: ${surface.ready}` };
  const probe = {
    mode: () => {
      const el = document.querySelector('[data-testid="workspace-container"]');
      return el && el.children.length ? "" : "the mode workspace container is empty (the mode renderer did not mount)";
    },
    view: () => {
      const body = document.querySelector("[data-plugin-view-scroll]");
      const content = body && [...body.children].filter((n) => !n.matches('[role="alert"], [role="status"]'));
      return content?.length && !body.textContent?.includes("Back to home") ? "" : "the plugin view body is empty or shows the host's unavailable message";
    },
    settings: (name) => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog?.textContent?.toLowerCase().includes(name.toLowerCase()) ? "" : "the settings dialog does not mention the plugin";
    },
  }[surface.kind];
  if (!probe) return { status: "SKIPPED", detail: `${surface.kind} surface has no "ready" selector: plugin content cannot be told apart from host UI` };
  // Hosts mount plugin content after hydration ("Loading workspace..."): poll, then report the last problem.
  await page.waitForFunction((fn, name) => !new Function(`return (${fn})`)()(name), { polling: 250, timeout: CONTENT_TIMEOUT }, probe.toString(), pluginName).catch(() => undefined);
  const problem = await page.evaluate(probe, pluginName);
  return problem ? { status: "FAIL", detail: problem } : { status: "PASS", detail: `${surface.kind} content rendered` };
}
