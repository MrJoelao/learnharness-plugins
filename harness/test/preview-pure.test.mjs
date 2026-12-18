import test from "node:test";
import assert from "node:assert/strict";
import { checkBrowserArgs, deriveSurfaces, findDistLeaks, loopbackUrl, missingWorkspaceModes, modesToOpen, parseHarnessJson, pickSurfaces, sanitize, selectPlugin } from "../lib/preview-pure.mjs";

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

test("deriveSurfaces: a selected mode surface does not require the other mode workspaces", () => {
  const harness = parseHarnessJson({ surfaces: [{ id: "a", kind: "mode", modeId: "m1" }, { id: "b", kind: "mode", modeId: "m2" }] });
  const lp = { id: "p", modes: [{ modeId: "m1" }, { modeId: "m2" }], workspaces: [{ modeId: "m2", id: "w2", url: "http://localhost:1/workspaces/w2" }] };
  const base = { baseUrl: "http://localhost:1", pluginId: "p", launchPlugin: lp, harness };
  const only = deriveSurfaces({ ...base, selected: "b" });
  assert.deepEqual(only.map((s) => s.id), ["b", "settings"]);
  assert.throws(() => deriveSurfaces({ ...base, selected: "a" }), /no workspace exists for mode "m1"/);
  assert.throws(() => deriveSurfaces(base), /no workspace/);
  const both = { ...lp, workspaces: [...lp.workspaces, { modeId: "m1", id: "w1", url: "http://localhost:1/workspaces/w1" }] };
  assert.deepEqual(deriveSurfaces({ ...base, launchPlugin: both }).map((s) => s.id), ["a", "b", "settings"]);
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

test("dist leaks, loopback", () => {
  assert.deepEqual(findDistLeaks(["main.js", "dev/harness.json", "x/harness.json", "a.test.mjs", "b/c.spec.ts", "assets/scenarios/x.json", "assets/dev/ok.png", "dev\\win.js", "styles.css"]), ["dev/harness.json", "x/harness.json", "a.test.mjs", "b/c.spec.ts", "dev/win.js"]);
  assert.ok(loopbackUrl("http://localhost:3105") && loopbackUrl("http://127.0.0.1:1") && loopbackUrl("http://[::1]:1"));
  assert.ok(!loopbackUrl("http://example.com") && !loopbackUrl("https://localhost") && !loopbackUrl("nonsense"));
});

test("checkBrowserArgs: allowlist of commands and flags, navigation targets returned", () => {
  assert.deepEqual(checkBrowserArgs(["open", "http://localhost:3105/x"]), { ok: true, urls: ["http://localhost:3105/x"] });
  assert.deepEqual(checkBrowserArgs(["snapshot", "-i"]), { ok: true, urls: [] });
  assert.deepEqual(checkBrowserArgs(["snapshot", "-d", "3", "-s", "#app"]), { ok: true, urls: [] });
  assert.deepEqual(checkBrowserArgs(["scroll", "down", "-200"]), { ok: true, urls: [] });
  assert.deepEqual(checkBrowserArgs(["fill", "@e2", "http://example.com"]), { ok: true, urls: [] });
  for (const bad of [[], ["batch", "open http://example.com"], ["--config", "x.json", "snapshot"], ["--config=x.json", "snapshot"], ["--engine", "firefox", "open", "http://localhost:1"], ["--args", "--foo", "snapshot"],
    ["--auto-connect", "snapshot"], ["-p", "browserbase", "snapshot"], ["--provider", "x", "open"], ["snapshot", "--cdp", "9222"], ["connect", "9222"], ["auth", "list"], ["plugin", "list"], ["tab", "new", "http://example.com"], ["close", "--all"], ["state", "load", "x"]]) {
    assert.equal(checkBrowserArgs(bad).ok, false, JSON.stringify(bad));
  }
});

test("parseHarnessJson uses the supplied secret env pattern", () => {
  const value = { scenarios: [{ id: "s", module: "./s.mjs", env: { MY_FLAG: "1" } }] };
  assert.ok(parseHarnessJson(value));
  assert.throws(() => parseHarnessJson(value, { secretEnv: /FLAG/ }), /secret-looking/);
});
