import test from "node:test";
import assert from "node:assert/strict";
import { checkBrowserArgs, childEnv, findDistLeaks, loopbackUrl, parseHarnessJson, sanitize, selectPlugin } from "../lib/preview-pure.mjs";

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
  bad({ defaultSurface: 3 }, /defaultSurface/);
  bad({ scenarios: [{ id: "s", module: "../x.mjs" }] }, /module/);
  bad({ scenarios: [{ id: "s", module: "./x.mjs", env: { MY_API_KEY: "k" } }] }, /secret-looking/);
  bad({ scenarios: [{ id: "s", module: "./x.mjs", env: { lower: "1" } }] }, /invalid variable name/);
  bad({ tests: ["tests/x.mjs"] }, /tests\[0\]\.path/);
  bad({ tests: [{ path: "./t", requires: ["gpu"] }] }, /requires/);
  bad({ bogus: 1 }, /unknown key "bogus"/);
  assert.throws(() => parseHarnessJson([]), /object/);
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

test("childEnv: allowlist drops proxy/CA/npm settings unless named in LH_HARNESS_ENV_PASSTHROUGH", () => {
  const source = { PATH: "/bin", HTTPS_PROXY: "http://p", NODE_EXTRA_CA_CERTS: "/ca.pem", npm_config_registry: "r", SECRET: "s" };
  assert.deepEqual(childEnv(source), { PATH: "/bin" });
  assert.deepEqual(childEnv({ ...source, LH_HARNESS_ENV_PASSTHROUGH: "HTTPS_PROXY, NODE_EXTRA_CA_CERTS,missing" }), { PATH: "/bin", HTTPS_PROXY: "http://p", NODE_EXTRA_CA_CERTS: "/ca.pem" });
});
