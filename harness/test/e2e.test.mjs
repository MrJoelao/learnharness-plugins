/** Framework e2e: real host + Chrome. Slow (each instance boots a Next dev server). */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { repoRoot, resolveHost } from "../lib/host.mjs";
import { readLock } from "../lib/launcher.mjs";

const host = resolveHost();
const { NODE_TEST_CONTEXT: _outer, ...baseEnv } = process.env;
const run = (script, args, env = {}) =>
  spawnSync(process.execPath, [path.join(repoRoot, "harness", script), ...args], { cwd: repoRoot, encoding: "utf8", env: { ...baseEnv, ...env }, timeout: 600_000 });
const evidenceOf = (r) => /^evidence: (.+)$/m.exec(r.stderr)?.[1];
const fixture = (name) => path.join("harness", "fixtures", name);
const noInstance = async () => {
  const lock = await readLock(host);
  assert.ok(!lock || !fs.existsSync(lock.scratch), `instance left running: ${lock?.scratch}`);
};

after(async () => {
  const lock = await readLock(host);
  if (lock && fs.existsSync(lock.scratch)) run("stop.mjs", [lock.scratch]);
});

test("test:ui passes on fixture-view and leaves nothing behind", async () => {
  const r = run("test-ui.mjs", ["--path", fixture("fixture-view"), "--no-build"]);
  assert.equal(r.status, 0, r.stderr.slice(-3000));
  const dir = evidenceOf(r);
  const report = JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"));
  assert.equal(report.ok, true);
  assert.ok(fs.existsSync(path.join(dir, "panel-dark.png")) && fs.existsSync(path.join(dir, "panel-light.png")));
  assert.ok(fs.existsSync(path.join(dir, "axe.json")) && fs.existsSync(path.join(dir, "server.log")));
  assert.ok(!JSON.stringify(report).includes(os.homedir()), "report leaks the home directory");
  await noInstance();
});

test("test:ui passes on fixture-mode with the seeded scenario (RPC, persistence across restart, errors, async)", async () => {
  const r = run("test-ui.mjs", ["--path", fixture("fixture-mode"), "--scenario", "seeded", "--no-build"]);
  assert.equal(r.status, 0, r.stderr.slice(-3000));
  await noInstance();
});

test("a failing plugin test exits 1 and evidence exists before teardown", async () => {
  const r = run("test-ui.mjs", ["--path", fixture("fixture-mode"), "--scenario", "seeded", "--no-build"], { LH_HARNESS_SELFTEST_FAIL: "1" });
  assert.equal(r.status, 1, r.stderr.slice(-3000));
  const dir = evidenceOf(r);
  assert.ok(dir, "evidence dir not printed");
  const report = JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"));
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((c) => c.id === "plugin-tests")?.status, "FAIL");
  assert.ok(fs.readdirSync(dir).some((f) => f.endsWith(".png")), "no screenshot in evidence");
  assert.ok(fs.existsSync(path.join(dir, "server.log")) && fs.existsSync(path.join(dir, "tests.log")));
  await noInstance();
});

function bundle(files, { links = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bundle-"));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(dir, name));
  return dir;
}
const manifest = (id) => JSON.stringify({ apiVersion: 1, id, name: "Bad", version: "0.0.0", minAppVersion: "0.7.0", main: "main.js" });
const mainJs = "export function activate(ctx) { ctx.signal.addEventListener('abort', () => {}); }\n";

test("rejections: symlink in bundle -> 3 (host), bad manifest -> 7, failing build -> 6, dev content in dist -> 7", async () => {
  const link = bundle({ "dist/manifest.json": manifest("bad-link"), "dist/main.js": mainJs }, { links: { "dist/link.js": "main.js" } });
  assert.equal(run("preview.mjs", ["--path", link, "--no-build", "--detach", "--json"]).status, 3);
  await noInstance();

  const badManifest = bundle({ "dist/manifest.json": manifest("Bad_ID"), "dist/main.js": mainJs });
  assert.equal(run("preview.mjs", ["--path", badManifest, "--no-build", "--json"]).status, 7);

  const failingBuild = bundle({ "dist/manifest.json": manifest("bad-build"), "dist/main.js": mainJs, "package.json": JSON.stringify({ name: "x", scripts: { build: "exit 1" } }) });
  assert.equal(run("preview.mjs", ["--path", failingBuild, "--json"]).status, 6);

  const leak = bundle({ "dist/manifest.json": manifest("bad-leak"), "dist/main.js": mainJs, "dist/dev/harness.json": "{}" });
  assert.equal(run("preview.mjs", ["--path", leak, "--no-build", "--json"]).status, 7);

  assert.equal(run("preview.mjs", ["--path", path.join(os.tmpdir(), "missing-plugin-dir")]).status, 2);
});

test("foreground preview prints one JSON line and stops cleanly on SIGTERM", async () => {
  const child = spawn(process.execPath, [path.join(repoRoot, "harness", "preview.mjs"), "--path", fixture("fixture-mode"), "--no-build", "--json"], { cwd: repoRoot, env: baseEnv, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise((resolve) => child.on("close", resolve));
  const line = await new Promise((resolve) => child.stdout.once("data", (c) => resolve(String(c).trim())));
  const info = JSON.parse(line);
  assert.equal(info.plugin, "fixture-mode");
  assert.ok(fs.existsSync(info.scratch));
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
  assert.ok(!fs.existsSync(info.scratch), "scratch left behind");
  await noInstance();
});

test("scaffolded plugins (lab: discovered mode, tool: view) pass test:ui with zero harness changes", async () => {
  const parent = fs.mkdtempSync(path.join(repoRoot, ".cache", "scaffold-e2e-"));
  try {
    for (const [template, id] of [["lab", "scaf-lab"], ["tool", "scaf-tool"]]) {
      const s = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "create-plugin.mjs"), id, `--template=${template}`, "--dir", parent], { cwd: repoRoot, encoding: "utf8" });
      assert.equal(s.status, 0, s.stderr);
      const r = run("test-ui.mjs", ["--path", path.join(parent, id)]);
      assert.equal(r.status, 0, `${template}: ${r.stderr.slice(-3000)}`);
      assert.ok(!fs.existsSync(path.join(parent, id, "dist", "dev")), "dev/ must not reach dist");
      await noInstance();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a plugin without UI passes cleanly and says so; --surface errors list candidates and exit 2", async () => {
  const noUi = bundle({ "dist/manifest.json": manifest("no-ui"), "dist/main.js": mainJs });
  const r = run("test-ui.mjs", ["--path", noUi, "--no-build"]);
  assert.equal(r.status, 0, r.stderr.slice(-3000));
  assert.match(r.stderr, /no UI surfaces/);
  const report = JSON.parse(fs.readFileSync(path.join(evidenceOf(r), "report.json"), "utf8"));
  assert.deepEqual([report.ok, report.pluginUi, report.surfaces], [true, "no-ui", []]);
  await noInstance();

  const bad = run("test-ui.mjs", ["--path", fixture("fixture-mode"), "--no-build", "--surface", "nope"]);
  assert.equal(bad.status, 2, bad.stderr.slice(-3000));
  assert.match(bad.stderr, /Unknown surface "nope"\. Available: main/);
  await noInstance();
});

test("--surface selects an auto-discovered mode (by its generated id)", async () => {
  const parent = fs.mkdtempSync(path.join(repoRoot, ".cache", "surface-e2e-"));
  try {
    const s = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "create-plugin.mjs"), "surf-lab", "--template=lab", "--dir", parent], { cwd: repoRoot, encoding: "utf8" });
    assert.equal(s.status, 0, s.stderr);
    const r = run("test-ui.mjs", ["--path", path.join(parent, "surf-lab"), "--surface", "mode-surf-lab-mode"]);
    assert.equal(r.status, 0, r.stderr.slice(-3000));
    const report = JSON.parse(fs.readFileSync(path.join(evidenceOf(r), "report.json"), "utf8"));
    assert.equal(report.pluginUi, "verified");
    assert.equal(report.surfaces.find((x) => x.id === "mode-surf-lab-mode")?.status, "verified");
    await noInstance();
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
