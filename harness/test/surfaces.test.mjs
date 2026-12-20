import test from "node:test";
import assert from "node:assert/strict";
import { parseHarnessJson } from "../lib/preview-pure.mjs";
import { classifySurface, coverageOf, defaultSurfaceOf, discoverSurfaces, formatSurfaceReport, modesNeedingWorkspace, resolveUrls, scanFrontendSource, selectSurfaces, SurfaceError, verdictOf, verdictPasses } from "../lib/surfaces.mjs";

const none = parseHarnessJson({});
const ids = (list) => list.map((s) => s.id);

test("scanFrontendSource: views with literal ids, settings, context-only contributions, dynamic ids", () => {
  const src = `ctx.registerView({id:"panel",name:"P",mount(){}});ctx.registerView({ name: "x", id: 'second' });
    ctx.registerSettings(schema);ctx.registerAction({id:"run",name:"Run"});ctx.registerSidePanel({ id: "side" });
    ctx.registerCodeBlock(r);ctx.ui.openDialog(p,o);ctx.registerView(makeView());`;
  const scan = scanFrontendSource(src);
  assert.deepEqual(scan.filter((s) => s.kind === "view").map((s) => s.id), ["panel", "second", null]);
  assert.ok(scan.some((s) => s.kind === "settings"));
  assert.deepEqual(scan.filter((s) => ["action", "side-panel", "code-block", "dialog"].includes(s.kind)).map((s) => [s.kind, s.id]), [["action", "run"], ["side-panel", "side"], ["code-block", null], ["dialog", null]]);
  assert.deepEqual(scanFrontendSource("export function activate(){}"), []);
});

test("scanFrontendSource: bracket and optional-chaining calls are parsed; aliases and computed names are reported as unparsed", () => {
  const scan = scanFrontendSource(`ctx["registerView"]({id:"a"});ctx?.registerView({id:"b"});ctx[\`registerView\`]({ id: "c" });ctx['registerSettings'](s);ctx["registerAction"]({id:"run"});ctx.ui["openDialog"](p)`);
  assert.deepEqual(scan.filter((s) => s.kind === "view").map((s) => s.id), ["a", "b", "c"]);
  assert.ok(scan.some((s) => s.kind === "settings") && scan.some((s) => s.kind === "action" && s.id === "run") && scan.some((s) => s.kind === "dialog"));
  assert.ok(!scan.some((s) => s.kind === "unparsed"), "fully parsed source is not flagged");
  for (const src of [`const {registerView}=ctx;registerView({id:"a"})`, `const r=ctx.registerSettings;r(s)`, `ctx["register"+"View"]({id:"a"})`, `ctx.registerView({id:"a"});const f=ctx.registerView`]) {
    assert.ok(scanFrontendSource(src).some((s) => s.kind === "unparsed"), src);
  }
  const [surface] = discoverSurfaces({ modes: [], scan: scanFrontendSource(`const {registerView}=ctx;registerView(v)`), harness: none }).filter((s) => s.kind === "unparsed");
  assert.equal(surface.openable, false);
  assert.match(surface.reason, /cannot parse/);
  const verdict = verdictOf([{ status: classifySurface({ surface, selected: true, checks: [] }).status }]);
  assert.equal(verdict, "unverified", "undetectable UI is never reported as no-ui");
  assert.equal(verdictPasses(verdict), false);
});

test("discoverSurfaces: runtime modes, static views and settings, context-only entries, stable order", () => {
  const scan = scanFrontendSource(`c.registerView({id:"panel"});c.registerSettings(s);c.registerAction({id:"run"})`);
  const out = discoverSurfaces({ modes: [{ modeId: "a" }, { modeId: "b" }], scan, harness: none });
  assert.deepEqual(ids(out), ["mode-a", "mode-b", "view-panel", "settings", "action-run"]);
  assert.deepEqual(out.map((s) => s.openable), [true, true, true, true, false]);
  assert.match(out[4].reason, /placement/);
});

test("discoverSurfaces: declared surfaces replace the discovered one with the same target; settings is no longer assumed", () => {
  const harness = parseHarnessJson({ surfaces: [{ id: "main", kind: "mode", modeId: "a", ready: ".x" }, { id: "c", kind: "route", path: "/z" }] });
  const out = discoverSurfaces({ modes: [{ modeId: "a" }, { modeId: "b" }], scan: [], harness });
  assert.deepEqual(ids(out), ["main", "c", "mode-b"]);
  assert.equal(out[0].source, "declared");
  assert.equal(discoverSurfaces({ modes: [{ modeId: "a" }], scan: [], harness: none }).some((s) => s.kind === "settings"), false);
});

test("discoverSurfaces: ambiguous ids fail with both candidates; declared mode the plugin does not register is a problem", () => {
  const clash = parseHarnessJson({ surfaces: [{ id: "mode-b", kind: "route", path: "/z" }] });
  assert.throws(() => discoverSurfaces({ modes: [{ modeId: "b" }], scan: [], harness: clash }), (e) => e instanceof SurfaceError && /Ambiguous surface id "mode-b"/.test(e.message) && /declared route/.test(e.message) && /runtime mode "b"/.test(e.message));
  assert.throws(() => discoverSurfaces({ modes: [{ modeId: "A b" }, { modeId: "a-b" }], scan: [], harness: none }), /Ambiguous surface id "mode-a-b"/);
  const ghost = parseHarnessJson({ surfaces: [{ id: "g", kind: "mode", modeId: "ghost" }] });
  const [s] = discoverSurfaces({ modes: [{ modeId: "a" }], scan: [], harness: ghost });
  assert.match(s.problem, /"ghost" is not registered.*registered: a/);
});

test("discoverSurfaces: no UI at all is empty; a dynamic view id is reported undetectable", () => {
  assert.deepEqual(discoverSurfaces({ modes: [], scan: [], harness: none }), []);
  assert.equal(discoverSurfaces({ modes: [], scan: [{ kind: "view", id: null }], harness: none })[0].id, "view-dynamic");
});

const surfaces = discoverSurfaces({
  modes: [{ modeId: "notes" }, { modeId: "panel" }],
  scan: scanFrontendSource(`c.registerView({id:"panel"});c.registerView({id:"notes"})`),
  harness: none,
});

test("selectSurfaces: exact id, unique bare name, ambiguous bare name, unknown, none selected", () => {
  assert.deepEqual(ids(selectSurfaces({ surfaces, wanted: "mode-notes" })), ["mode-notes"]);
  assert.deepEqual(ids(selectSurfaces({ surfaces })), ids(surfaces));
  assert.throws(() => selectSurfaces({ surfaces, wanted: "notes" }), (e) => e instanceof SurfaceError && /Ambiguous surface "notes": matches mode-notes \(mode\), view-notes \(view\)/.test(e.message));
  assert.throws(() => selectSurfaces({ surfaces, wanted: "nope" }), /Unknown surface "nope". Available: mode-notes/);
  assert.throws(() => selectSurfaces({ surfaces: [], wanted: "x" }), /no UI surfaces/);
  const only = discoverSurfaces({ modes: [{ modeId: "solo" }], scan: [], harness: none });
  assert.deepEqual(ids(selectSurfaces({ surfaces: only, wanted: "solo" })), ["mode-solo"]);
});

test("defaultSurface: declared id may name an auto-discovered surface; unknown fails; fallback is the first openable", () => {
  assert.equal(defaultSurfaceOf({ surfaces, wanted: "view-panel" }).id, "view-panel");
  assert.throws(() => defaultSurfaceOf({ surfaces, wanted: "x" }), /defaultSurface "x" matches no surface/);
  assert.equal(defaultSurfaceOf({ surfaces }).id, "mode-notes");
  assert.equal(defaultSurfaceOf({ surfaces: [] }), undefined);
});

test("modesNeedingWorkspace and resolveUrls only touch the selected surfaces", () => {
  const selected = selectSurfaces({ surfaces, wanted: "mode-panel" });
  assert.deepEqual(modesNeedingWorkspace({ selected, workspaces: [] }), ["panel"]);
  assert.deepEqual(modesNeedingWorkspace({ selected, workspaces: [{ modeId: "panel", id: "w" }] }), []);
  const [mode] = resolveUrls({ surfaces: selected, baseUrl: "http://localhost:1", pluginId: "p", workspaces: [{ modeId: "panel", id: "w1", url: "http://localhost:1/workspaces/w1" }] });
  assert.deepEqual([mode.url, mode.workspaceId], ["http://localhost:1/workspaces/w1", "w1"]);
  const urls = resolveUrls({ surfaces: [{ id: "v", kind: "view", viewId: "a b", openable: true }, { id: "r", kind: "route", path: "/z", openable: true }, { id: "s", kind: "settings", openable: true }, { id: "x", kind: "action", openable: false }], baseUrl: "http://localhost:1", pluginId: "p", workspaces: [] });
  assert.deepEqual(urls.map((s) => s.url), ["http://localhost:1/plugins/p/a%20b", "http://localhost:1/z", "http://localhost:1/chat/new", undefined]);
  assert.match(resolveUrls({ surfaces, baseUrl: "http://localhost:1", pluginId: "p", workspaces: [] })[0].problem, /no workspace exists/);
});

const check = (id, surface, status, detail = "") => ({ id, surface, status, detail });
const view = { id: "v", kind: "view", openable: true };

test("classifySurface: verified needs a passing plugin-content proof, host-only evidence is never verified", () => {
  const base = [check("load", "v", "PASS"), check("no-plugin-error", "v", "PASS"), check("console-errors", "v", "PASS")];
  assert.equal(classifySurface({ surface: view, selected: true, checks: [...base, check("plugin-content", "v", "PASS", "view content rendered")] }).status, "verified");
  const hostOnly = classifySurface({ surface: view, selected: true, checks: base });
  assert.equal(hostOnly.status, "skipped");
  assert.match(hostOnly.reason, /not reached/);
  const unprovable = classifySurface({ surface: { id: "r", kind: "route", openable: true }, selected: true, checks: [check("load", "r", "PASS"), check("plugin-content", "r", "SKIPPED", "route has no ready selector")] });
  assert.deepEqual([unprovable.status, unprovable.reason], ["undetectable", "route has no ready selector"]);
});

test("classifySurface: failures win, problems fail, unselected skip, context-only are undetectable", () => {
  const failing = classifySurface({ surface: view, selected: true, checks: [check("plugin-content", "v", "PASS"), check("console-errors", "v", "FAIL"), check("console-errors", "v", "FAIL"), check("axe", "v", "FAIL")] });
  assert.deepEqual([failing.status, failing.reason], ["failed", "console-errors, axe"]);
  assert.equal(classifySurface({ surface: { ...view, problem: "no workspace" }, selected: true, checks: [] }).status, "failed");
  assert.equal(classifySurface({ surface: view, selected: false, checks: [] }).status, "skipped");
  assert.equal(classifySurface({ surface: { id: "a", kind: "action", openable: false, reason: "needs a placement" }, selected: true, checks: [] }).status, "undetectable");
  assert.equal(classifySurface({ surface: view, selected: true, checks: [check("load", "other", "FAIL")] }).status, "skipped");
});

test("verdict: failed > verified (all) > partial (some) > no-ui > unverified, and only verified/partial/no-ui pass by default", () => {
  const s = (status) => ({ status });
  assert.equal(verdictOf([s("verified"), s("failed")]), "failed");
  assert.equal(verdictOf([s("verified"), s("verified")]), "verified");
  assert.equal(verdictOf([s("verified"), s("undetectable"), s("skipped")]), "partial");
  assert.equal(verdictOf([]), "no-ui");
  assert.equal(verdictOf([s("skipped"), s("undetectable")]), "unverified");
  assert.deepEqual(["verified", "partial", "no-ui", "unverified", "failed"].map((v) => verdictPasses(v)), [true, true, true, false, false]);
  assert.equal(verdictPasses("unverified", { allowUnverified: true }), true);
  assert.equal(verdictPasses("failed", { allowUnverified: true }), false);
});

test("coverage names the surfaces a partial verdict leaves unverified", () => {
  const surfaces = [{ id: "v", status: "verified", reason: "ok" }, { id: "a", status: "undetectable", reason: "needs a placement" }, { id: "b", status: "skipped", reason: "not selected" }];
  assert.deepEqual(coverageOf(surfaces), { verified: 1, total: 3, unverified: [{ id: "a", status: "undetectable", reason: "needs a placement" }, { id: "b", status: "skipped", reason: "not selected" }] });
  assert.deepEqual(coverageOf([]), { verified: 0, total: 0, unverified: [] });
});

test("formatSurfaceReport lists every surface with status and reason; the empty plugin says so", () => {
  const text = formatSurfaceReport({ surfaces: [{ id: "v", kind: "view", status: "verified", reason: "ok" }, { id: "a", kind: "action", status: "undetectable", reason: "needs a placement" }], verdict: "verified" });
  assert.match(text, /verified\s+v\s+view\s+ok/);
  assert.match(text, /undetectable\s+a\s+action\s+needs a placement/);
  const partial = formatSurfaceReport({ surfaces: [{ id: "v", kind: "view", status: "verified" }, { id: "a", kind: "action", status: "undetectable" }], verdict: "partial" });
  assert.match(partial, /plugin UI: partial \(1 of 2 surfaces verified; NOT verified: a\)/);
  assert.match(formatSurfaceReport({ surfaces: [], verdict: "no-ui" }), /no UI surfaces/);
  assert.doesNotMatch(formatSurfaceReport({ surfaces: [], verdict: "not reached" }), /no UI surfaces/);
});
