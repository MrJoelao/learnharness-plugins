import test from "node:test";
import assert from "node:assert/strict";
import { deriveSurfaces, findDistLeaks, isIgnoredUrl, loopbackUrl, missingWorkspaceModes, modesToOpen, parseHarnessJson, pickSurfaces, sanitize, selectPlugin } from "../lib/preview-pure.mjs";

const plugins = [{ id: "a", dir: "/r/a" }, { id: "b", dir: "/r/b" }];

test("selectPlugin: id, env, cwd, sole plugin, ambiguity, unknown", () => {
  assert.deepEqual(selectPlugin({ id: "b", cwd: "/r", plugins }), { kind: "found", plugin: plugins[1] });
  assert.equal(selectPlugin({ env: { LH_PLUGIN: "a" }, cwd: "/r", plugins }).plugin.id, "a");
  assert.equal(selectPlugin({ cwd: "/r/b/src", plugins }).plugin.id, "b");
  assert.equal(selectPlugin({ cwd: "/r/bb", plugins: [plugins[1], { id: "c", dir: "/r/c" }] }).kind, "ambiguous");
  assert.equal(selectPlugin({ cwd: "/r", plugins: [plugins[0]] }).plugin.id, "a");
  assert.equal(selectPlugin({ cwd: "/r", plugins }).kind, "ambiguous");
  assert.deepEqual(selectPlugin({ id: "zzz", cwd: "/r", plugins }), { kind: "unknown", id: "zzz" });
  assert.equal(selectPlugin({ id: "a", env: { LH_PLUGIN: "b" }, cwd: "/r", plugins }).plugin.id, "a");
});

const valid = {
  surfaces: [{ id: "main", kind: "mode", modeId: "m" }, { id: "panel", kind: "view", viewId: "v" }, { id: "prefs", kind: "settings" }, { id: "custom", kind: "route", path: "/x/y" }],
  defaultSurface: "main",
  scenarios: [{ id: "seeded", surface: "main", module: "./scenarios/seeded.mjs", env: { MY_FLAG: "1" } }],
  tests: ["./tests/*.test.mjs", { path: "./tests/net/*.test.mjs", requires: ["network"] }],
};

test("parseHarnessJson accepts the documented shape and normalises", () => {
  const h = parseHarnessJson({ $schema: "x", ...valid });
  assert.equal(h.surfaces.length, 4);
  assert.deepEqual(h.tests[0], { path: "./tests/*.test.mjs", requires: [] });
  assert.equal(h.scenarios[0].env.MY_FLAG, "1");
  assert.equal(parseHarnessJson({}).defaultSurface, undefined);
});

test("parseHarnessJson rejects bad input with every problem listed", () => {
  const bad = (patch, re) => assert.throws(() => parseHarnessJson({ ...valid, ...patch }), re);
  bad({ surfaces: [{ id: "A", kind: "mode" }] }, /surfaces\[0\]\.id[\s\S]*modeId/);
  bad({ surfaces: [{ id: "r", kind: "route", path: "http://evil" }] }, /path/);
  bad({ surfaces: [{ id: "r", kind: "route", path: "//evil" }] }, /path/);
  bad({ surfaces: [{ id: "s", kind: "settings", extra: 1 }] }, /unknown key "extra"/);
  bad({ surfaces: [valid.surfaces[0], valid.surfaces[0]] }, /duplicate id/);
  bad({ defaultSurface: "nope" }, /defaultSurface/);
  bad({ scenarios: [{ id: "s", module: "../x.mjs" }] }, /module/);
  bad({ scenarios: [{ id: "s", module: "./x.mjs", surface: "ghost" }] }, /not declared/);
  bad({ scenarios: [{ id: "s", module: "./x.mjs", env: { MY_API_KEY: "k" } }] }, /secret-looking/);
  bad({ scenarios: [{ id: "s", module: "./x.mjs", env: { lower: "1" } }] }, /invalid variable name/);
  bad({ tests: ["tests/x.mjs"] }, /tests\[0\]\.path/);
  bad({ tests: [{ path: "./t", requires: ["gpu"] }] }, /requires/);
  bad({ bogus: 1 }, /unknown key "bogus"/);
  assert.throws(() => parseHarnessJson([]), /object/);
});

const launchPlugin = { id: "p", modes: [{ modeId: "m" }, { modeId: "extra" }], workspaces: [{ modeId: "m", id: "w1", url: "http://localhost:1/workspaces/w1" }] };

test("deriveSurfaces: declared, discovered modes, settings fallback", () => {
  const harness = parseHarnessJson({ surfaces: [{ id: "main", kind: "mode", modeId: "m" }, { id: "panel", kind: "view", viewId: "v w" }, { id: "c", kind: "route", path: "/z" }] });
  const out = deriveSurfaces({ baseUrl: "http://localhost:1", pluginId: "p", launchPlugin, harness });
  assert.deepEqual(out.map((s) => [s.id, s.url]), [
    ["main", "http://localhost:1/workspaces/w1"],
    ["panel", "http://localhost:1/plugins/p/v%20w"],
    ["c", "http://localhost:1/z"],
    ["settings", "http://localhost:1/chat/new"],
  ]);
  assert.equal(out[0].workspaceId, "w1");
  const discovered = deriveSurfaces({ baseUrl: "http://localhost:1", pluginId: "p", launchPlugin, harness: parseHarnessJson({}) });
  assert.deepEqual(discovered.map((s) => s.id), ["mode-m", "settings"]);
  assert.throws(() => deriveSurfaces({ baseUrl: "http://localhost:1", pluginId: "p", launchPlugin: { ...launchPlugin, workspaces: [] }, harness }), /no workspace/);
});

test("modes to open, missing workspaces, surface picking", () => {
  const harness = parseHarnessJson({ surfaces: [{ id: "a", kind: "mode", modeId: "m1" }, { id: "b", kind: "mode", modeId: "m2" }, { id: "v", kind: "view", viewId: "x" }] });
  assert.deepEqual(modesToOpen({ harness }), ["m1", "m2"]);
  assert.deepEqual(modesToOpen({ harness, surfaceId: "b" }), ["m2"]);
  assert.deepEqual(modesToOpen({ harness, scenario: { surface: "a" } }), ["m1"]);
  assert.deepEqual(modesToOpen({ harness, surfaceId: "v" }), []);
  assert.deepEqual(missingWorkspaceModes({ launchPlugin, harness: parseHarnessJson({}), selected: undefined }), ["extra"]);
  assert.deepEqual(missingWorkspaceModes({ launchPlugin, harness: parseHarnessJson({}), selected: "x" }), []);
  const surfaces = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(pickSurfaces({ surfaces }), surfaces);
  assert.deepEqual(pickSurfaces({ surfaces, surfaceId: "b" }), [{ id: "b" }]);
  assert.throws(() => pickSurfaces({ surfaces, surfaceId: "q" }), /Unknown surface/);
});

test("sanitize strips query strings, tokens and machine paths", () => {
  const out = sanitize("GET http://localhost:3105/api/x?token=abc#frag failed in /tmp/lh-run.1/data and /Users/me/p; Bearer abcdefgh12345 id ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", { scratch: "/tmp/lh-run.1", home: "/Users/me" });
  assert.equal(out, "GET http://localhost:3105/api/x failed in <scratch>/data and ~/p; <redacted> id <redacted>");
});

test("noise filter, dist leaks, loopback", () => {
  assert.ok(isIgnoredUrl("http://localhost:1/favicon.ico?x=1"));
  assert.ok(isIgnoredUrl("http://localhost:1/api/stt/token"));
  assert.ok(!isIgnoredUrl("http://localhost:1/api/plugins"));
  assert.deepEqual(findDistLeaks(["main.js", "dev/harness.json", "x/harness.json", "a.test.mjs", "scenarios/s.mjs", "styles.css"]), ["dev/harness.json", "x/harness.json", "a.test.mjs", "scenarios/s.mjs"]);
  assert.ok(loopbackUrl("http://localhost:3105") && loopbackUrl("http://127.0.0.1:1") && loopbackUrl("http://[::1]:1"));
  assert.ok(!loopbackUrl("http://example.com") && !loopbackUrl("https://localhost") && !loopbackUrl("nonsense"));
});
