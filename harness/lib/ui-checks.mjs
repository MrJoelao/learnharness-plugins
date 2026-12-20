/**
 * Generic, plugin-independent UI checks run in the page: layout, accessibility (axe, attributed), focus, visual diff.
 * Decisions (tolerances, attribution, diff thresholds) live in uicheck-pure.mjs; this file only measures.
 *
 * Attribution: a node belongs to the plugin when it sits inside the plugin surface container (see `containerOf`).
 * Everything else on the page is the host's and is reported, never blocking.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { decodePng, encodePng } from "./png.mjs";
import { attributeViolations, baselineName, classifyLayout, diffImages } from "./uicheck-pure.mjs";

/** CSS selector of the element(s) that hold the plugin's own UI on a surface, or null when it cannot be told apart from the host. */
export function containerOf(surface) {
  const byKind = { mode: '[data-testid="workspace-container"]', view: "[data-plugin-view-scroll]", settings: '[role="dialog"] .lh-root' }[surface.kind];
  return byKind ?? surface.ready ?? null;
}

// ---- layout ----------------------------------------------------------------

/** Runs in the page. Returns raw candidates; classifyLayout decides. */
function layoutProbe(containerSelector) {
  const roots = containerSelector ? [...document.querySelectorAll(containerSelector)] : [];
  const inPlugin = (el) => roots.some((r) => r.contains(el));
  const label = (el) => {
    const id = el.getAttribute("data-testid");
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    return `${el.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ""}${cls ? `.${cls}` : ""}`;
  };
  const clipsX = (cs) => cs.overflowX !== "visible";
  /** true when no ancestor below `stop` clips or scrolls horizontally, so the element's overflow is real. */
  const escapes = (el, stop) => {
    for (let n = el.parentElement; n && n !== stop && n !== document.body; n = n.parentElement) if (clipsX(getComputedStyle(n))) return false;
    return true;
  };
  /** Fixed-position UI (the copilot pill) is laid out against the window, not the plugin container. */
  const underFixed = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) if (getComputedStyle(n).position === "fixed") return true;
    return false;
  };
  const shown = (el, cs) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && cs.visibility !== "hidden" && cs.position !== "fixed" && !(cs.position === "absolute" && cs.clip !== "auto");
  };
  const out = [];
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;

  const wide = [...document.body.querySelectorAll("*")]
    .filter((el) => {
      const cs = getComputedStyle(el);
      return shown(el, cs) && el.getBoundingClientRect().right > vw + 2 && escapes(el, null);
    })
    .map((el) => ({ el, excess: Math.round(el.getBoundingClientRect().right - vw) }))
    .sort((a, b) => b.excess - a.excess);
  if (document.documentElement.scrollWidth > vw + 2) {
    const mine = wide.find((w) => inPlugin(w.el));
    out.push(mine ? { kind: "overflow-document", inPlugin: true, target: label(mine.el), excess: mine.excess, detail: `the page scrolls horizontally at ${vw}px` } : { kind: "overflow-document", inPlugin: false, target: wide[0] ? label(wide[0].el) : "page", excess: document.documentElement.scrollWidth - vw, detail: "host element" });
  }

  for (const root of roots) {
    const rect = root.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) out.push({ kind: "collapsed", inPlugin: true, target: label(root), excess: 0, detail: `plugin container is ${Math.round(rect.width)}x${Math.round(rect.height)}px inside the host layout` });
    out.push({ kind: "overflow-container", inPlugin: true, target: label(root), excess: root.scrollWidth - root.clientWidth, detail: "the plugin container scrolls horizontally" });
    const sides = [...root.querySelectorAll("*")]
      .filter((el) => shown(el, getComputedStyle(el)) && escapes(el, root) && !underFixed(el))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { el, excess: Math.round(Math.max(r.right - rect.right, rect.left - r.left)) };
      })
      .filter((w) => w.excess > 2)
      .sort((a, b) => b.excess - a.excess)
      .slice(0, 5);
    for (const w of sides) out.push({ kind: "overflow-container", inPlugin: true, target: label(w.el), excess: w.excess, detail: "extends past the plugin container" });
  }

  const owned = roots.flatMap((r) => [r, ...r.querySelectorAll("*")]);
  for (const el of owned) {
    if (el.closest("[data-lh-allow-clip]")) continue;
    const cs = getComputedStyle(el);
    if (!/hidden|clip/.test(cs.overflowX + cs.overflowY) || !el.clientWidth || !el.clientHeight) continue;
    const x = el.scrollWidth - el.clientWidth;
    const y = el.scrollHeight - el.clientHeight;
    if (x > 2 && cs.textOverflow !== "ellipsis" && /hidden|clip/.test(cs.overflowX)) out.push({ kind: "clipped", inPlugin: true, target: label(el), excess: x, detail: "content is cut off horizontally" });
    else if (y > 2 && /hidden|clip/.test(cs.overflowY) && cs.webkitLineClamp === "none") out.push({ kind: "clipped", inPlugin: true, target: label(el), excess: y, detail: "content is cut off vertically" });
  }

  const interactive = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="link"],[tabindex]:not([tabindex="-1"])';
  for (const el of roots.flatMap((r) => [...r.querySelectorAll(interactive)]).slice(0, 200)) {
    const cs = getComputedStyle(el);
    if (el.disabled || el.closest("[inert],[aria-hidden='true']") || cs.opacity === "0" || cs.visibility === "hidden") continue;
    const before = el.getBoundingClientRect();
    if (before.width < 1 || before.height < 1) continue;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
    if (cx < 0 || cy < 0 || cx > vw || cy > vh) {
      out.push({ kind: "unreachable", inPlugin: true, target: label(el), excess: 0, detail: "outside the window even after scrolling it into view" });
      continue;
    }
    const hit = document.elementFromPoint(cx, cy);
    if (hit && !el.contains(hit) && !hit.contains(el)) out.push({ kind: "unreachable", inPlugin: inPlugin(hit), target: label(el), excess: 0, detail: `covered by ${label(hit)}` });
  }
  return out;
}

export async function checkLayout(page, surface) {
  const candidates = await page.evaluate(layoutProbe, containerOf(surface));
  return classifyLayout(candidates);
}

// ---- accessibility ---------------------------------------------------------

/** axe-core: this repo's pinned devDependency, else the host checkout's copy. */
function axeSource(hostDir) {
  for (const base of [import.meta.url, path.join(hostDir, "package.json")]) {
    try {
      return createRequire(base).resolve("axe-core/axe.min.js");
    } catch { /* try the next location */ }
  }
  throw new Error("axe-core not found: run npm ci in this repo or npm run plugin:setup");
}

/** axe over the whole page; each node is tagged with `inPlugin`, then violations are split plugin / host. */
export async function checkAccessibility(page, surface, hostDir) {
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axeSource(hostDir) });
  const violations = await page.evaluate(async (selector) => {
    const result = await window.axe.run(document, { elementRef: true });
    return result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => ({ target: n.target.join(" "), inPlugin: Boolean(selector && n.element?.closest(selector)) })),
    }));
  }, containerOf(surface));
  return attributeViolations(violations);
}

// ---- focus and keyboard ----------------------------------------------------

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

/**
 * Keyboard smoke inside the plugin surface. The host disables Tab navigation by design (components/keyboard-shortcuts.tsx),
 * so Tab order is not asserted; focus must land on a visible control of the plugin and stay there after a harmless key.
 * LearnHarness has no focus ring (no-ring law), so no visible ring is demanded either.
 */
export async function keyboardInPlugin(page, surface) {
  const selector = containerOf(surface);
  const landed = await page.evaluate((sel, scopeSel) => {
    const scopes = scopeSel ? [...document.querySelectorAll(scopeSel)] : [document];
    const el = scopes.flatMap((r) => [...r.querySelectorAll(sel)]).find((n) => n instanceof HTMLElement && n.offsetParent !== null);
    el?.focus();
    return Boolean(el);
  }, FOCUSABLE, selector);
  if (!landed) return selector ? { status: "SKIPPED", detail: "the plugin surface has no focusable control to test" } : { status: "FAIL", detail: "no visible focusable element on the surface" };
  await page.keyboard.press("Shift");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const held = await page.evaluate((sel, scopeSel) => {
    const a = document.activeElement;
    return a instanceof HTMLElement && a.matches(sel) && (!scopeSel || Boolean(a.closest(scopeSel)));
  }, FOCUSABLE, selector);
  return held ? { status: "PASS", detail: "focus landed on a plugin control and held" } : { status: "FAIL", detail: "focus left the plugin control (or moved outside the plugin surface)" };
}

/** Settings is a host dialog: focus must be inside it once open (call right after opening), and Escape must close it. */
export const focusInDialog = (page) => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));

const inEditableField = (page) => page.evaluate(() => {
  const a = document.activeElement;
  return a instanceof HTMLElement && (a.isContentEditable || a.matches("input:not([type=checkbox]):not([type=radio]):not([type=button]),textarea,select"));
});

/**
 * The host's one-Escape law: a focused text field claims the first Escape (it blurs), and the dialog closes on the next.
 * Which control holds focus depends on how fast the settings rows mounted, so a slow machine can leave the first
 * Escape with a field. Press the second only when the first was consumed that way; a dialog that ignores Escape still fails.
 */
export async function escapeCloses(page, dialog = '[role="dialog"]', timeout = 5000) {
  const closed = () => page.waitForSelector(dialog, { hidden: true, timeout }).then(() => true, () => false);
  const inField = await inEditableField(page);
  await page.keyboard.press("Escape");
  if (inField && !(await inEditableField(page)) && (await page.$(dialog))) await page.keyboard.press("Escape");
  return closed();
}

// ---- visual regression -----------------------------------------------------

const FREEZE_CSS = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";

/**
 * Compare the viewport screenshot with dev/baselines/<surface>-<viewport>-<theme>.png.
 * Baselines are written only when `update` is true. No baseline -> SKIPPED (never a failure).
 * On a mismatch the actual image, the baseline copy and the diff land in <evidenceDir>/visual/.
 */
export async function visualCompare(page, { plugin, surface, viewport, theme, visual, update, evidenceDir }) {
  const name = baselineName({ surface: surface.id, viewport, theme });
  const css = `${FREEZE_CSS}${visual.mask.map((s) => `${s}{visibility:hidden!important}`).join("")}`;
  const style = await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts?.ready);
  const actualBytes = Buffer.from(await page.screenshot({ type: "png" }));
  await style.evaluate((node) => node.remove());
  const baselineFile = path.join(plugin.dir, "dev", "baselines", name);
  if (update) {
    fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
    fs.writeFileSync(baselineFile, actualBytes);
    return { status: "PASS", detail: `baseline written: dev/baselines/${name}` };
  }
  if (!fs.existsSync(baselineFile)) return { status: "SKIPPED", detail: `no baseline for dev/baselines/${name} (create it with --update-baseline)` };
  const result = diffImages(decodePng(fs.readFileSync(baselineFile)), decodePng(actualBytes), visual);
  if (result.match) return { status: "PASS", detail: result.reason };
  const dir = path.join(evidenceDir, "visual");
  fs.mkdirSync(dir, { recursive: true });
  const stem = name.replace(/\.png$/, "");
  fs.writeFileSync(path.join(dir, `${stem}-actual.png`), actualBytes);
  fs.copyFileSync(baselineFile, path.join(dir, `${stem}-baseline.png`));
  if (result.diff) fs.writeFileSync(path.join(dir, `${stem}-diff.png`), encodePng(result.diff));
  return { status: "FAIL", detail: `${result.reason}; evidence: visual/${stem}-diff.png` };
}
