/**
 * Testkit for plugin tests run by `npm run test:ui` (node --test, files listed in dev/harness.json).
 * Import it through the LH_TESTKIT env var the runner sets, so the path is the same for every plugin:
 *
 *   const { connect } = await import(process.env.LH_TESTKIT);
 *   const kit = await connect();
 *   ...
 *   await kit.close();
 *
 * connect() -> { preview, browser, page, surfaceUrl(id), open(id), api, theme(mode), captureEvidence(name),
 *                restart(), restartAndReopen(id), close(),
 *                // generic interactions (no plugin knowledge; selectors come from your test)
 *                click, fill, press, expectVisible, expectHidden, expectText, waitFor, validation, waitForState,
 *                checkDialog, setViewport, audit }
 *
 * What each helper is for: buttons (click), forms and validation (fill, press, validation), loading/empty/error
 * states (waitForState), async updates (expectText/waitFor), dialogs (checkDialog), persistence across a host
 * restart (restartAndReopen), frontend/backend integration (act through the UI, then assert `api.callPlugin(...)`
 * and the DOM), layout and accessibility of the current page (audit). Domain interactions belong in the plugin's tests.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { launchBrowser, openSurface, screenshot, setTheme } from "./lib/browser.mjs";
import { restartInstance } from "./lib/launcher.mjs";
import { createApi, withPluginApi } from "./lib/scenario.mjs";
import { checkAccessibility, checkLayout } from "./lib/ui-checks.mjs";
import { BUILTIN_VIEWPORTS } from "./lib/uicheck-pure.mjs";

const TIMEOUT = 10_000;

export async function connect() {
  const file = process.env.LH_PREVIEW_JSON;
  if (!file) throw new Error("LH_PREVIEW_JSON is not set: run this test through `npm run test:ui`");
  const preview = JSON.parse(fs.readFileSync(file, "utf8"));
  const api = withPluginApi(createApi(preview.url), preview.plugin.id);
  const browser = await launchBrowser(preview.hostDir);
  const page = await browser.newPage();
  const surface = (id) => {
    const hit = preview.surfaces.find((s) => s.id === id);
    if (!hit) throw new Error(`Unknown surface "${id}". Available: ${preview.surfaces.map((s) => s.id).join(", ")}`);
    return hit;
  };
  const waitFor = (fn, arg, { timeout = TIMEOUT, message = "condition" } = {}) =>
    page.waitForFunction(fn, { timeout, polling: 100 }, arg).catch(() => { throw new Error(`Timed out after ${timeout}ms waiting for ${message}`); });
  return {
    preview,
    browser,
    page,
    api,
    surfaceUrl: (id) => surface(id).url,
    /** Navigate the shared page to a surface and wait until it is ready. */
    open: (id) => openSurface(page, surface(id), preview.plugin.id),
    theme: (mode) => setTheme(api, mode),
    /** Screenshot into the run's evidence dir; returns the file path. */
    captureEvidence: (name) => screenshot(page, preview.evidenceDir, `test-${name.replace(/[^\w-]+/g, "-")}`),
    /** Host restart on the same scratch: storage persists, the page must be reloaded afterwards. */
    restart: async () => {
      await restartInstance({ dir: preview.hostDir }, preview.scratch, preview.plugin.dir); // scenario env comes from the scratch's session file
    },
    /** restart() then navigate back to the surface: the scratch (storage) persists, the page does not. */
    restartAndReopen: async (id) => {
      await restartInstance({ dir: preview.hostDir }, preview.scratch, preview.plugin.dir);
      return openSurface(page, surface(id), preview.plugin.id);
    },
    close: () => browser.close(),

    waitFor,
    click: async (selector) => {
      await page.waitForSelector(selector, { visible: true, timeout: TIMEOUT });
      await page.click(selector);
    },
    /** Replace the value of an input/textarea by typing, so the page's own input handlers run. */
    fill: async (selector, value) => {
      await page.waitForSelector(selector, { visible: true, timeout: TIMEOUT });
      await page.click(selector, { clickCount: 3 });
      await page.keyboard.press("Backspace");
      if (value) await page.type(selector, value);
    },
    press: (key) => page.keyboard.press(key),
    expectVisible: (selector, { timeout = TIMEOUT } = {}) => page.waitForSelector(selector, { visible: true, timeout }),
    expectHidden: (selector, { timeout = TIMEOUT } = {}) => page.waitForSelector(selector, { hidden: true, timeout }),
    /** Wait until the element's text equals a string or matches a RegExp (async updates, results, errors). */
    expectText: async (selector, expected, options) => {
      const arg = { selector, expected: expected instanceof RegExp ? { source: expected.source, flags: expected.flags } : String(expected), regexp: expected instanceof RegExp };
      await waitFor(({ selector: sel, expected: want, regexp }) => {
        const text = document.querySelector(sel)?.textContent?.trim() ?? null;
        return text !== null && (regexp ? new RegExp(want.source, want.flags).test(text) : text === want);
      }, arg, { message: `${selector} text ${expected}`, ...options });
    },
    /** Native validity of a field: { invalid, message } from aria-invalid / constraint validation / aria-describedby text. */
    validation: (selector) => page.$eval(selector, (el) => {
      const described = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(" ");
      const invalid = el.getAttribute("aria-invalid") === "true" || (el.validity ? !el.validity.valid : false);
      return { invalid, message: described || el.validationMessage || "" };
    }),
    /**
     * Wait until exactly this state is the visible one. `selectors`: { loading, content, empty, error, ... } -> CSS selector each.
     * Use it to prove the loading, empty and error states exist and replace each other.
     */
    waitForState: async (selectors, name, options) => {
      assert.ok(selectors[name], `no selector for state "${name}"`);
      await waitFor(({ selectors: map, name: want }) => {
        const shown = (sel) => {
          const el = document.querySelector(sel);
          return Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
        };
        const visibleNames = Object.keys(map).filter((n) => shown(map[n]));
        return visibleNames.length === 1 && visibleNames[0] === want;
      }, { selectors, name }, { message: `state "${name}" to be the only visible state`, ...options });
    },
    /**
     * Dialog contract: the trigger opens a dialog, focus moves inside it, Escape closes it and focus returns inside `returnTo` (default: the trigger; pass a wrapper selector when the host restores focus to the control's container).
     * Throws (assert) on the first violation; returns once closed. `dialog` defaults to the host's [role="dialog"].
     */
    checkDialog: async ({ trigger, dialog = '[role="dialog"]', returnTo = trigger }) => {
      await page.waitForSelector(trigger, { visible: true, timeout: TIMEOUT });
      await page.focus(trigger);
      await page.keyboard.press("Enter");
      await page.waitForSelector(dialog, { visible: true, timeout: TIMEOUT });
      assert.ok(await page.evaluate((sel) => Boolean(document.activeElement?.closest(sel)), dialog), "focus did not move into the dialog");
      await page.keyboard.press("Escape");
      await page.waitForSelector(dialog, { hidden: true, timeout: TIMEOUT });
      // The host restores focus in a task after the dialog unmounts, so the element can be gone a moment before focus is back.
      const returned = await page.waitForFunction((sel) => Boolean(document.querySelector(sel)?.contains(document.activeElement)), { timeout: TIMEOUT }, returnTo).then(() => true, () => false);
      assert.ok(returned, `focus did not return into ${returnTo} after the dialog closed`);
    },
    /** Built-in viewport name (desktop, small, mobile) or {width,height}. */
    setViewport: (viewport) => page.setViewport(typeof viewport === "string" ? BUILTIN_VIEWPORTS[viewport] : viewport),
    /** Layout and accessibility of the CURRENT page for a surface, split plugin/host exactly as test:ui does: { layout, a11y }. */
    audit: async (id) => ({ layout: await checkLayout(page, surface(id)), a11y: await checkAccessibility(page, surface(id), preview.hostDir) }),
  };
}
