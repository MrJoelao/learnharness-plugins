import assert from "node:assert/strict";
import test from "node:test";
import { decodePng, encodePng } from "../lib/png.mjs";
import { parseHarnessJson } from "../lib/preview-pure.mjs";
import { attributeViolations, baselineName, classifyLayout, diffImages, resolveViewports } from "../lib/uicheck-pure.mjs";

const image = (width, height, fill) => ({ width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : fill)) });
const paint = (img, x, y, value) => img.data.set([value, value, value, 255], (y * img.width + x) * 4);

test("viewports: default desktop+small, harness.json list, --viewport flag and all, unknown names fail", () => {
  assert.deepEqual(resolveViewports({}).map((v) => v.name), ["desktop", "small"]);
  const custom = { name: "tablet", width: 768, height: 1024 };
  assert.deepEqual(resolveViewports({ configured: [custom] }).map((v) => v.name), ["tablet"]);
  assert.deepEqual(resolveViewports({ flag: "mobile,desktop", configured: [custom] }).map((v) => v.name), ["mobile", "desktop"]);
  assert.deepEqual(resolveViewports({ flag: "all", configured: [custom] }).map((v) => v.name), ["desktop", "small", "mobile", "tablet"]);
  assert.throws(() => resolveViewports({ flag: "desktop,watch" }), /Unknown viewport "watch"\. Available: desktop, small, mobile/);
});

test("harness.json: viewports and visual are validated, unknown values rejected", () => {
  const ok = parseHarnessJson({ viewports: ["mobile", { name: "wide", width: 1920, height: 1080 }], visual: { tolerance: { pixel: 0.2, ratio: 0.01 }, mask: [".clock"] } });
  assert.deepEqual(ok.viewports.map((v) => v.name), ["mobile", "wide"]);
  assert.deepEqual(ok.visual, { pixelThreshold: 0.2, maxDiffRatio: 0.01, mask: [".clock"] });
  assert.deepEqual(parseHarnessJson({}).visual, { pixelThreshold: 0.1, maxDiffRatio: 0.001, mask: [] });
  assert.throws(() => parseHarnessJson({ viewports: ["watch"], visual: { tolerance: { pixel: 2 }, mask: [1], extra: 1 } }), (e) => /unknown viewport "watch"/.test(e.message) && /tolerance.pixel/.test(e.message) && /visual.mask/.test(e.message) && /visual: unknown key "extra"/.test(e.message));
});

test("layout: sub-tolerance excess is ignored; only plugin-attributed findings block; host findings are reported apart", () => {
  const verdict = classifyLayout([
    { kind: "overflow-container", inPlugin: true, target: "div", excess: 1 },
    { kind: "overflow-container", inPlugin: true, target: "div.wide", excess: 1600 },
    { kind: "overflow-document", inPlugin: false, target: "aside", excess: 40 },
    { kind: "unreachable", inPlugin: true, target: "button", excess: 0, detail: "covered" },
    { kind: "unreachable", inPlugin: false, target: "button", excess: 0 },
  ]);
  assert.deepEqual(verdict.plugin.map((f) => f.target), ["div.wide", "button"]);
  assert.equal(verdict.host.length, 2);
  assert.equal(verdict.ok, false);
  assert.equal(classifyLayout([{ kind: "overflow-document", inPlugin: false, target: "aside", excess: 400 }]).ok, true);
  assert.equal(classifyLayout([{ kind: "collapsed", inPlugin: true, target: "div", excess: 0 }]).ok, false);
});

test("a11y attribution: nodes inside the plugin container are plugin-owned, the rest host-owned, only plugin serious/critical block", () => {
  const split = attributeViolations([
    { id: "button-name", impact: "critical", help: "x", nodes: [{ target: ".lh-root button", inPlugin: true }, { target: "header button", inPlugin: false }] },
    { id: "color-contrast", impact: "serious", help: "x", nodes: [{ target: "nav a", inPlugin: false }] },
    { id: "region", impact: "moderate", help: "x", nodes: [{ target: ".lh-root p", inPlugin: true }] },
  ]);
  assert.deepEqual(split.plugin.map((v) => [v.id, v.nodes]), [["button-name", 1], ["region", 1]]);
  assert.deepEqual(split.host.map((v) => [v.id, v.nodes]), [["button-name", 1], ["color-contrast", 1]]);
  assert.deepEqual(split.blocking.map((v) => v.id), ["button-name"]);
  assert.equal(attributeViolations([{ id: "color-contrast", impact: "critical", nodes: [{ target: "nav a", inPlugin: false }] }]).blocking.length, 0);
});

test("diffImages: identical matches, ratio threshold and pixel threshold decide, size change never matches", () => {
  const base = image(10, 10, 100);
  assert.equal(diffImages(base, image(10, 10, 100)).match, true);
  const changed = image(10, 10, 100);
  paint(changed, 0, 0, 255);
  paint(changed, 1, 0, 255);
  const strict = diffImages(base, changed, { maxDiffRatio: 0.01 });
  assert.deepEqual([strict.match, strict.diffPixels], [false, 2]);
  assert.equal(diffImages(base, changed, { maxDiffRatio: 0.02 }).match, true);
  assert.equal(diffImages(base, image(10, 10, 105)).match, true);
  assert.equal(diffImages(base, image(10, 10, 160), { maxDiffRatio: 0 }).match, false);
  assert.equal(diffImages(base, image(10, 10, 160), { pixelThreshold: 0.9, maxDiffRatio: 0 }).match, true);
  const resized = diffImages(base, image(10, 11, 100));
  assert.deepEqual([resized.match, resized.diff], [false, null]);
  assert.match(resized.reason, /size changed 10x10 -> 10x11/);
});

test("diff image marks differing pixels red", () => {
  const changed = image(4, 4, 100);
  paint(changed, 2, 1, 0);
  const { diff } = diffImages(image(4, 4, 100), changed, { maxDiffRatio: 0 });
  assert.deepEqual([...diff.data.subarray((1 * 4 + 2) * 4, (1 * 4 + 2) * 4 + 4)], [255, 0, 0, 255]);
});

test("PNG codec round-trips RGBA and decodes RGB, and baselines have stable names", () => {
  const img = image(7, 5, 40);
  paint(img, 3, 2, 200);
  const back = decodePng(encodePng(img));
  assert.deepEqual([back.width, back.height], [7, 5]);
  assert.deepEqual(back.data, img.data);
  assert.throws(() => decodePng(Buffer.from("nope")), /not a PNG/);
  assert.equal(baselineName({ surface: "panel", viewport: "small", theme: "dark" }), "panel-small-dark.png");
});
