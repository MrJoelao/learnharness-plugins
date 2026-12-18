/** Browser layer: puppeteer-core and axe-core come from the HOST checkout (no dependency here). */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { findChrome } from "./host.mjs";
import { isIgnoredUrl } from "./preview-pure.mjs";

export const VIEWPORT = { width: 1280, height: 800 };
const NAV_TIMEOUT = 60_000;
const SETTLE_TIMEOUT = 30_000;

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

/** Collects what a page emitted; ignorable host noise is dropped at the source. */
export function watchPage(page) {
  const seen = { console: [], http: [], pageErrors: [] };
  page.on("console", (msg) => {
    if (msg.type() !== "error" || isIgnoredUrl(msg.location()?.url ?? "")) return;
    seen.console.push({ text: msg.text(), url: msg.location()?.url ?? "" });
  });
  page.on("pageerror", (error) => seen.pageErrors.push({ text: String(error?.message ?? error) }));
  page.on("response", (res) => {
    if (res.status() >= 400 && !isIgnoredUrl(res.url())) seen.http.push({ status: res.status(), method: res.request().method(), url: res.url() });
  });
  return seen;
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
