/** Pure logic of the generic UI checks (viewports, layout classification, a11y attribution, pixel diff). No I/O; tests: harness/test/uicheck-pure.test.mjs. */

// ---- viewports -------------------------------------------------------------

export const BUILTIN_VIEWPORTS = {
  desktop: { name: "desktop", width: 1280, height: 800 },
  small: { name: "small", width: 800, height: 600 },
  mobile: { name: "mobile", width: 390, height: 844 },
};
export const DEFAULT_VIEWPORTS = ["desktop", "small"];
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** harness.json entry (built-in name or {name,width,height}) -> viewport; pushes problems to `errors`. */
export function parseViewport(raw, where, errors) {
  if (typeof raw === "string") {
    if (!BUILTIN_VIEWPORTS[raw]) return void errors.push(`${where}: unknown viewport "${raw}" (built-in: ${Object.keys(BUILTIN_VIEWPORTS).join(", ")}; or give {name,width,height})`);
    return BUILTIN_VIEWPORTS[raw];
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void errors.push(`${where}: must be a built-in name or {name,width,height}`);
  const keys = Object.keys(raw).filter((k) => !["name", "width", "height"].includes(k));
  if (keys.length) errors.push(`${where}: unknown key "${keys[0]}"`);
  if (typeof raw.name !== "string" || !NAME.test(raw.name)) errors.push(`${where}.name: must match ${NAME}`);
  for (const k of ["width", "height"]) if (!Number.isInteger(raw[k]) || raw[k] < 200 || raw[k] > 4000) errors.push(`${where}.${k}: integer between 200 and 4000`);
  return { name: raw.name, width: raw.width, height: raw.height };
}

/**
 * Viewports of a run. Precedence: --viewport flag (comma list of names, or "all"), then dev/harness.json `viewports`,
 * then the default set (desktop, small). The flag may name any built-in or configured viewport. Throws on unknown names.
 */
export function resolveViewports({ flag, configured = [] }) {
  const known = { ...BUILTIN_VIEWPORTS, ...Object.fromEntries(configured.map((v) => [v.name, v])) };
  const names = flag ? (flag === "all" ? Object.keys(known) : flag.split(",").map((s) => s.trim()).filter(Boolean)) : configured.length ? configured.map((v) => v.name) : DEFAULT_VIEWPORTS;
  const unknown = names.filter((n) => !known[n]);
  if (unknown.length) throw new Error(`Unknown viewport ${unknown.map((n) => `"${n}"`).join(", ")}. Available: ${Object.keys(known).join(", ")}`);
  return [...new Set(names)].map((n) => known[n]);
}

// ---- visual config ---------------------------------------------------------

export const DEFAULT_VISUAL = { pixelThreshold: 0.1, maxDiffRatio: 0.001, mask: [] };

/** harness.json `visual`: { tolerance?: {pixel?, ratio?}, mask?: [css selectors] }. */
export function parseVisual(raw, errors) {
  if (raw === undefined) return { ...DEFAULT_VISUAL };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void errors.push("visual: must be an object") ?? { ...DEFAULT_VISUAL };
  for (const key of Object.keys(raw)) if (!["tolerance", "mask"].includes(key)) errors.push(`visual: unknown key "${key}"`);
  const tol = raw.tolerance ?? {};
  for (const key of Object.keys(tol)) if (!["pixel", "ratio"].includes(key)) errors.push(`visual.tolerance: unknown key "${key}"`);
  const inRange = (v, where) => v === undefined || (typeof v === "number" && v >= 0 && v <= 1) || void errors.push(`visual.tolerance.${where}: number between 0 and 1`);
  inRange(tol.pixel, "pixel");
  inRange(tol.ratio, "ratio");
  const mask = raw.mask ?? [];
  if (!Array.isArray(mask) || mask.some((s) => typeof s !== "string" || !s)) errors.push("visual.mask: must be an array of CSS selectors");
  return { pixelThreshold: tol.pixel ?? DEFAULT_VISUAL.pixelThreshold, maxDiffRatio: tol.ratio ?? DEFAULT_VISUAL.maxDiffRatio, mask: Array.isArray(mask) ? mask.filter((s) => typeof s === "string" && s) : [] };
}

// ---- layout ----------------------------------------------------------------

/** Pixels a measurement may exceed its bound before it counts (sub-pixel rounding, scrollbars). */
export const LAYOUT_TOLERANCE_PX = 2;

/**
 * Probe candidates -> verdict. `candidates`: [{kind, inPlugin, target, excess, detail}] measured in the page:
 *   overflow-container  a plugin scroll/overflow box scrolls horizontally (excess = scrollWidth - clientWidth)
 *   overflow-document   the page scrolls horizontally (excess = scrollWidth - viewport width); attributed by `inPlugin`
 *   clipped             overflow:hidden/clip box with more content than it shows (excess in px)
 *   unreachable         an interactive control the user cannot reach (excess unused)
 *   collapsed           the plugin root has no size inside the host container
 * Only plugin-attributed findings block: the same finding on a host element is reported separately.
 */
export function classifyLayout(candidates) {
  const real = candidates.filter((c) => c.kind === "unreachable" || c.kind === "collapsed" || c.excess > LAYOUT_TOLERANCE_PX);
  const plugin = real.filter((c) => c.inPlugin);
  const host = real.filter((c) => !c.inPlugin);
  return { plugin, host, ok: plugin.length === 0 };
}

export const describeFinding = (f) => `${f.kind} ${f.target}${f.excess ? ` (+${f.excess}px)` : ""}${f.detail ? `: ${f.detail}` : ""}`;

// ---- accessibility ---------------------------------------------------------

export const BLOCKING_IMPACTS = ["serious", "critical"];

/**
 * axe violations whose nodes carry `inPlugin` -> split by owner. A violation is plugin-owned when at least one of
 * its nodes sits inside the plugin surface container; only those nodes are listed under `plugin`, the rest under `host`.
 * `blocking` = plugin violations with serious/critical impact (host findings never block).
 */
export function attributeViolations(violations) {
  const plugin = [];
  const host = [];
  for (const v of violations) {
    const mine = v.nodes.filter((n) => n.inPlugin);
    const theirs = v.nodes.filter((n) => !n.inPlugin);
    const base = { id: v.id, impact: v.impact ?? "unknown", help: v.help };
    if (mine.length) plugin.push({ ...base, nodes: mine.length, targets: mine.slice(0, 3).map((n) => n.target) });
    if (theirs.length) host.push({ ...base, nodes: theirs.length, targets: theirs.slice(0, 3).map((n) => n.target) });
  }
  return { plugin, host, blocking: plugin.filter((v) => BLOCKING_IMPACTS.includes(v.impact)) };
}

// ---- visual diff -----------------------------------------------------------

/** Perceptual colour distance in 0..1 (YIQ delta, as in pixelmatch), alpha blended on white. */
function colorDelta(a, b, i) {
  const blend = (c, alpha) => 255 + (c - 255) * alpha;
  const alphaA = a[i + 3] / 255;
  const alphaB = b[i + 3] / 255;
  const [r1, g1, b1] = [blend(a[i], alphaA), blend(a[i + 1], alphaA), blend(a[i + 2], alphaA)];
  const [r2, g2, b2] = [blend(b[i], alphaB), blend(b[i + 1], alphaB), blend(b[i + 2], alphaB)];
  const dy = (r1 - r2) * 0.29889531 + (g1 - g2) * 0.58662247 + (b1 - b2) * 0.11448223;
  const di = (r1 - r2) * 0.59597799 - (g1 - g2) * 0.2741761 - (b1 - b2) * 0.32180189;
  const dq = (r1 - r2) * 0.21147017 - (g1 - g2) * 0.52261711 + (b1 - b2) * 0.31114694;
  return (0.5053 * dy * dy + 0.299 * di * di + 0.1957 * dq * dq) / 35215;
}

/**
 * Compare two RGBA images. A pixel differs when its colour distance exceeds `pixelThreshold` (0..1); the images
 * match when differing pixels / total <= `maxDiffRatio`. Different sizes never match. Returns the diff image
 * (differing pixels red over a faded copy of the baseline) next to the counts.
 */
export function diffImages(baseline, actual, { pixelThreshold = DEFAULT_VISUAL.pixelThreshold, maxDiffRatio = DEFAULT_VISUAL.maxDiffRatio } = {}) {
  if (baseline.width !== actual.width || baseline.height !== actual.height) {
    return { match: false, reason: `size changed ${baseline.width}x${baseline.height} -> ${actual.width}x${actual.height}`, diffPixels: null, ratio: 1, diff: null };
  }
  const { width, height } = actual;
  const total = width * height;
  const diff = new Uint8Array(total * 4);
  let diffPixels = 0;
  for (let p = 0; p < total; p += 1) {
    const i = p * 4;
    if (colorDelta(baseline.data, actual.data, i) > pixelThreshold * pixelThreshold) {
      diffPixels += 1;
      diff.set([255, 0, 0, 255], i);
    } else {
      const gray = 255 - (255 - (baseline.data[i] * 0.3 + baseline.data[i + 1] * 0.59 + baseline.data[i + 2] * 0.11)) * 0.25;
      diff.set([gray, gray, gray, 255], i);
    }
  }
  const ratio = total ? diffPixels / total : 0;
  return { match: ratio <= maxDiffRatio, reason: `${diffPixels} of ${total} pixels differ (${(ratio * 100).toFixed(3)}%, allowed ${(maxDiffRatio * 100).toFixed(3)}%)`, diffPixels, ratio, diff: { width, height, data: diff } };
}

/** Stable baseline file name for a surface/viewport/theme triple. */
export const baselineName = ({ surface, viewport, theme }) => `${surface}-${viewport}-${theme}.png`;
