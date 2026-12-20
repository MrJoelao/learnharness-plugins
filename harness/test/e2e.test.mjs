/** Framework e2e: real host + Chrome. Slow (each instance boots a Next dev server). */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { cacheDir, currentEnv, pinPath, repoRoot, resolveHost } from "../lib/host.mjs";
import { decodePng, encodePng } from "../lib/png.mjs";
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
  assert.deepEqual(report.viewports, ["desktop", "small"]);
  assert.ok(fs.existsSync(path.join(dir, "panel-small-dark.png")));
  for (const theme of ["dark", "light"]) assert.deepEqual(report.axe.panel[theme].plugin, [], `plugin a11y violations in ${theme}`);
  assert.ok(report.hostIssues.every((h) => h.source === "a11y" || h.source === "layout"));
  assert.deepEqual(["desktop", "small"].map((v) => report.layout.panel[v].plugin.length), [0, 0]);
  assert.equal(report.checks.find((c) => c.id === "dialog-focus" && c.surface === "prefs")?.status, "PASS");
  assert.equal(report.visual, null);
  const printed = r.stderr.split("\n").filter((l) => /^\[test:ui\] (PASS|FAIL|SKIPPED) /.test(l)).length;
  assert.match(r.stderr, new RegExp(`of ${printed} checks`), "the printed check lines must add up to the reported total");
  assert.match(r.stderr, /PASS panel\/dark axe: plugin: \d+ violation/, "axe prints its violation count next to PASS");
  assert.match(r.stderr, /PASS panel\/dark plugin-content/);
  assert.equal(report.pluginUi, "partial", "an undetectable surface keeps fixture-view from being fully verified");
  assert.deepEqual([report.coverage.verified, report.coverage.total, report.coverage.unverified.map((u) => u.id)], [3, 4, ["ui-dialog"]]);
  await noInstance();
});

test("a plugin that overflows and has accessibility violations fails (plugin findings only; host findings stay non-blocking)", async () => {
  const r = run("test-ui.mjs", ["--path", fixture("fixture-bad-ui"), "--no-build", "--a11y-strict", "--viewport", "desktop"]);
  assert.equal(r.status, 1, r.stderr.slice(-3000));
  const report = JSON.parse(fs.readFileSync(path.join(evidenceOf(r), "report.json"), "utf8"));
  assert.equal(report.pluginUi, "failed");
  assert.equal(report.surfaces.find((s) => s.id === "broken")?.status, "failed");
  const failed = report.checks.filter((c) => c.status === "FAIL").map((c) => c.id);
  assert.deepEqual([...new Set(failed)].sort(), ["axe", "layout"]);
  assert.match(r.stderr, /FAIL broken\/dark axe: .*\n    (button-name|image-alt) \[/, "a failing check prints its findings");
  assert.match(r.stderr, /FAIL broken\/dark layout: .*\n    \S/);
  assert.ok(report.layout.broken.desktop.plugin.some((f) => f.kind === "overflow-container" && f.excess > 1000));
  assert.deepEqual(report.axe.broken.dark.plugin.map((v) => v.id).sort(), ["button-name", "image-alt"]);
  assert.ok(report.hostIssues.length > 0 && report.hostIssues.every((h) => !["button-name", "image-alt"].includes(h.id)), "plugin violations leaked into hostIssues");
  assert.ok(fs.existsSync(path.join(evidenceOf(r), "broken-dark.png")), "evidence saved on failure");
  await noInstance();

  const lenient = run("test-ui.mjs", ["--path", fixture("fixture-bad-ui"), "--no-build", "--viewport", "desktop"]);
  assert.equal(lenient.status, 1, "overflow alone must still fail without --a11y-strict");
  const lenientReport = JSON.parse(fs.readFileSync(path.join(evidenceOf(lenient), "report.json"), "utf8"));
  assert.deepEqual([...new Set(lenientReport.checks.filter((c) => c.status === "FAIL").map((c) => c.id))], ["layout"]);
  await noInstance();
});

for (const [name, surface] of [["fixture-empty-view", "view-empty"], ["fixture-hidden-view", "view-hidden"], ["fixture-transparent-view", "view-transparent"], ["fixture-throw-view", "view-boom"], ["fixture-empty-settings", "settings"], ["fixture-empty-mode", "mode-empty"]]) {
  test(`${name}: a plugin UI that renders nothing fails test:ui and is not verified`, async () => {
    const r = run("test-ui.mjs", ["--path", fixture(name), "--no-build", "--viewport", "desktop"]);
    assert.equal(r.status, 1, r.stderr.slice(-3000));
    const report = JSON.parse(fs.readFileSync(path.join(evidenceOf(r), "report.json"), "utf8"));
    assert.equal(report.ok, false);
    assert.notEqual(report.pluginUi, "verified");
    assert.equal(report.surfaces.find((s) => s.id === surface)?.status, "failed");
    assert.equal(report.checks.find((c) => c.id === "plugin-content" && c.surface === surface)?.status, "FAIL");
    await noInstance();
  });
}

test("fixture-declarative-settings: settings declared as a host-rendered row schema are verified", async () => {
  const r = run("test-ui.mjs", ["--path", fixture("fixture-declarative-settings"), "--no-build", "--viewport", "desktop"]);
  assert.equal(r.status, 0, r.stderr.slice(-3000));
  const report = JSON.parse(fs.readFileSync(path.join(evidenceOf(r), "report.json"), "utf8"));
  assert.equal(report.ok, true);
  assert.equal(report.pluginUi, "verified");
  assert.deepEqual(report.coverage, { verified: 1, total: 1, unverified: [] });
  assert.equal(report.surfaces.find((s) => s.id === "settings")?.status, "verified");
  assert.equal(report.checks.find((c) => c.id === "plugin-content" && c.surface === "settings")?.status, "PASS");
  await noInstance();
});

test("visual regression: no baseline is skipped, --update-baseline writes, a changed baseline fails with a diff image, nothing is auto-updated", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-visual-"));
  try {
    const copy = path.join(dir, "fixture-view");
    fs.cpSync(path.join(repoRoot, fixture("fixture-view")), copy, { recursive: true });
    const flags = ["--path", copy, "--no-build", "--viewport", "desktop,small"];
    const visualChecks = (r) => JSON.parse(fs.readFileSync(path.join(evidenceOf(r), "report.json"), "utf8")).checks.filter((c) => c.id === "visual");
    const baselines = path.join(copy, "dev", "baselines");

    const first = run("test-ui.mjs", [...flags, "--visual"]);
    assert.equal(first.status, 0, first.stderr.slice(-3000));
    assert.ok(visualChecks(first).length >= 3 && visualChecks(first).every((c) => c.status === "SKIPPED" && /no baseline/.test(c.detail)));
    assert.ok(!fs.existsSync(baselines), "a compare run must not create baselines");
    await noInstance();

    const update = run("test-ui.mjs", [...flags, "--update-baseline"]);
    assert.equal(update.status, 0, update.stderr.slice(-3000));
    assert.ok(["panel-desktop-dark.png", "panel-desktop-light.png", "panel-small-dark.png"].every((f) => fs.existsSync(path.join(baselines, f))));
    await noInstance();

    const target = path.join(baselines, "panel-desktop-dark.png");
    const image = decodePng(fs.readFileSync(target));
    for (let y = 100; y < 300; y += 1) for (let x = 100; x < 400; x += 1) image.data.set([255, 0, 255, 255], (y * image.width + x) * 4);
    fs.writeFileSync(target, encodePng(image));
    const before = Object.fromEntries(fs.readdirSync(baselines).map((f) => [f, fs.readFileSync(path.join(baselines, f)).toString("base64")]));

    const compare = run("test-ui.mjs", [...flags, "--visual"]);
    assert.equal(compare.status, 1, compare.stderr.slice(-3000));
    const checks = visualChecks(compare);
    assert.deepEqual(checks.filter((c) => c.status === "FAIL").map((c) => [c.surface, c.theme, c.viewport ?? "desktop"]), [["panel", "dark", "desktop"]]);
    assert.ok(checks.length >= 3 && checks.filter((c) => c.status === "PASS").length === checks.length - 1, "unchanged baselines must match (rendering is not deterministic)");
    assert.ok(fs.existsSync(path.join(evidenceOf(compare), "visual", "panel-desktop-dark-diff.png")), "diff image missing");
    assert.deepEqual(Object.fromEntries(fs.readdirSync(baselines).map((f) => [f, fs.readFileSync(path.join(baselines, f)).toString("base64")])), before, "baselines changed without --update-baseline");
    await noInstance();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("test:ui passes on fixture-mode with the seeded scenario (RPC, persistence across restart, errors, async)", async () => {
  const r = run("test-ui.mjs", ["--path", fixture("fixture-mode"), "--scenario", "seeded", "--no-build"]);
  assert.equal(r.status, 0, r.stderr.slice(-3000));
  await noInstance();
});

test("a failing plugin test exits 1 and evidence exists before teardown", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-failing-fixture-"));
  const copy = path.join(temp, "fixture-mode");
  fs.cpSync(fixture("fixture-mode"), copy, { recursive: true });
  const configFile = path.join(copy, "dev", "harness.json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  config.scenarios.find((s) => s.id === "seeded").env.LH_HARNESS_SELFTEST_FAIL = "1";
  fs.writeFileSync(configFile, JSON.stringify(config));
  const r = run("test-ui.mjs", ["--path", copy, "--scenario", "seeded", "--no-build"]);
  fs.rmSync(temp, { recursive: true, force: true });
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

// ---- instance and scenario lifecycle ---------------------------------------------------------

const lifecycleEnv = (extra = {}) => {
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lh-marker-")), "marker.txt");
  return { env: { LH_LIFECYCLE_MARKER: marker, ...extra }, marks: () => (fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").trim().split("\n") : []) };
};
const detach = (env = {}, extra = []) => run("preview.mjs", ["--path", fixture("fixture-mode"), "--no-build", "--scenario", "lifecycle", "--detach", "--json", ...extra], env);
const lockPid = async () => (await readLock(host)).pid;

test("detached preview: plugin:stop runs scenario teardown, restart keeps the scratch, stop deletes it", async () => {
  const { env, marks } = lifecycleEnv();
  const start = detach(env);
  assert.equal(start.status, 0, start.stderr.slice(-3000));
  const { scratch } = JSON.parse(start.stdout.trim().split("\n").pop());
  assert.deepEqual(marks(), ["setup"]);

  fs.writeFileSync(path.join(scratch, "data", "keep-me"), "x");
  const restart = run("restart.mjs", ["--path", fixture("fixture-mode"), "--no-build", "--json"], env);
  assert.equal(restart.status, 0, restart.stderr.slice(-3000));
  assert.ok(fs.existsSync(path.join(scratch, "data", "keep-me")), "restart must keep the scratch data");
  assert.deepEqual(marks(), ["setup"], "restart must not run teardown");

  const stop = run("stop.mjs", [], env);
  assert.equal(stop.status, 0, stop.stderr);
  assert.deepEqual(marks(), ["setup", "teardown"]);
  assert.ok(!fs.existsSync(scratch), "scratch must be deleted on the final stop");
  await noInstance();
  assert.equal(run("stop.mjs", []).status, 0, "stop is idempotent");
});

test("a failing teardown is reported, the instance is stopped anyway, exit code 1", async () => {
  const { env, marks } = lifecycleEnv();
  assert.equal(detach(env).status, 0);
  const stop = run("stop.mjs", [], { ...env, LH_LIFECYCLE_FAIL: "teardown" });
  assert.equal(stop.status, 1);
  assert.match(stop.stderr, /teardown failed: lifecycle teardown failed on purpose/);
  assert.deepEqual(marks(), ["setup", "teardown"]);
  await noInstance();
});

test("failed or hung scenario setup: teardown runs, instance stopped, nothing left behind", async () => {
  for (const fail of ["setup", "hang"]) {
    const { env, marks } = lifecycleEnv({ LH_LIFECYCLE_FAIL: fail, LH_HARNESS_HOOK_TIMEOUT_MS: "3000" });
    for (const extra of [["--detach"], []]) {
      const r = run("preview.mjs", ["--path", fixture("fixture-mode"), "--no-build", "--scenario", "lifecycle", "--json", ...extra], env);
      assert.equal(r.status, 1, `${fail} ${extra}: ${r.stderr.slice(-2000)}`);
      assert.match(r.stderr, fail === "hang" ? /scenario setup timed out/ : /lifecycle setup failed on purpose/);
      assert.ok(marks().includes("teardown"), `${fail}: teardown did not run (${marks()})`);
      await noInstance();
    }
  }
});

test("foreground preview runs teardown on SIGTERM and removes the scratch", async () => {
  const { env, marks } = lifecycleEnv();
  const child = spawn(process.execPath, [path.join(repoRoot, "harness", "preview.mjs"), "--path", fixture("fixture-mode"), "--no-build", "--scenario", "lifecycle", "--json"], { cwd: repoRoot, env: { ...baseEnv, ...env }, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise((resolve) => child.on("close", resolve));
  const info = JSON.parse(await new Promise((resolve) => child.stdout.once("data", (c) => resolve(String(c).trim()))));
  const conflict = run("preview.mjs", ["--path", fixture("fixture-view"), "--no-build", "--json"]);
  assert.equal(conflict.status, 8, conflict.stderr.slice(-2000));
  assert.match(conflict.stderr, /Ctrl\+C/);
  const refusedStop = run("stop.mjs", []);
  assert.equal(refusedStop.status, 1);
  assert.match(refusedStop.stderr, /another terminal.*--force/);
  assert.ok(fs.existsSync(info.scratch), "plugin:stop must not kill a live foreground run without --force");
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
  assert.deepEqual(marks(), ["setup", "teardown"]);
  assert.ok(!fs.existsSync(info.scratch));
  await noInstance();
});

test("Ctrl+C reaches only the preview wrapper: teardown runs while the instance still serves", async () => {
  const { env, marks } = lifecycleEnv({ LH_LIFECYCLE_PROBE: "1" });
  // detached = its own process group, like a foreground job of a terminal; the group signal is the terminal's Ctrl+C.
  const child = spawn(process.execPath, [path.join(repoRoot, "harness", "preview.mjs"), "--path", fixture("fixture-mode"), "--no-build", "--scenario", "lifecycle", "--json"], { cwd: repoRoot, env: { ...baseEnv, ...env }, stdio: ["ignore", "pipe", "ignore"], detached: true });
  const exited = new Promise((resolve) => child.on("close", resolve));
  const info = JSON.parse(await new Promise((resolve) => child.stdout.once("data", (c) => resolve(String(c).trim()))));
  process.kill(-child.pid, "SIGINT");
  assert.equal(await exited, 0);
  assert.deepEqual(marks(), ["setup", "teardown", "teardown-server-up"]);
  assert.ok(!fs.existsSync(info.scratch));
  await noInstance();
});

test("instance conflict: test:ui and preview refuse a live preview untouched; --stop-preview replaces it explicitly", async () => {
  const { env, marks } = lifecycleEnv();
  assert.equal(detach(env).status, 0);
  const before = (await readLock(host)).scratch;

  const ui = run("test-ui.mjs", ["--path", fixture("fixture-view"), "--no-build"], env);
  assert.equal(ui.status, 8, ui.stderr.slice(-2000));
  assert.match(ui.stderr, /one instance per checkout.*plugin:stop.*--stop-preview/);
  assert.equal(run("preview.mjs", ["--path", fixture("fixture-view"), "--no-build", "--detach"], env).status, 8);
  assert.equal((await readLock(host)).scratch, before, "the live preview must be untouched");
  assert.deepEqual(marks(), ["setup"]);

  const replaced = run("test-ui.mjs", ["--path", fixture("fixture-view"), "--no-build", "--stop-preview"], env);
  assert.equal(replaced.status, 0, replaced.stderr.slice(-3000));
  assert.deepEqual(marks(), ["setup", "teardown"], "the replaced preview's teardown ran");
  assert.ok(!fs.existsSync(before));
  await noInstance();
});

test("--stop-preview never kills a live foreground run; a failing teardown of a replaced preview fails the replacement run", async () => {
  const fg = lifecycleEnv();
  const child = spawn(process.execPath, [path.join(repoRoot, "harness", "preview.mjs"), "--path", fixture("fixture-mode"), "--no-build", "--scenario", "lifecycle", "--json"], { cwd: repoRoot, env: { ...baseEnv, ...fg.env }, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise((resolve) => child.on("close", resolve));
  const info = JSON.parse(await new Promise((resolve) => child.stdout.once("data", (c) => resolve(String(c).trim()))));
  const refused = run("test-ui.mjs", ["--path", fixture("fixture-view"), "--no-build", "--stop-preview"]);
  assert.equal(refused.status, 8, refused.stderr.slice(-2000));
  assert.match(refused.stderr, /another terminal.*only replaces a detached preview/);
  assert.ok(fs.existsSync(info.scratch), "the live foreground run must survive --stop-preview");
  assert.deepEqual(fg.marks(), ["setup"]);
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
  await noInstance();

  const { env } = lifecycleEnv();
  assert.equal(detach(env).status, 0);
  const replaced = run("test-ui.mjs", ["--path", fixture("fixture-view"), "--no-build", "--stop-preview", "--viewport", "desktop"], { ...env, LH_LIFECYCLE_FAIL: "teardown" });
  assert.equal(replaced.status, 1, replaced.stderr.slice(-3000));
  const report = JSON.parse(fs.readFileSync(path.join(evidenceOf(replaced), "report.json"), "utf8"));
  assert.equal(report.ok, false);
  assert.match(report.checks.find((c) => c.id === "replaced-instance-teardown")?.detail ?? "", /lifecycle teardown failed on purpose/);
  await noInstance();
});

test("plugin:stop still stops a recorded instance after harness/host.json changed", async () => {
  const { env, marks } = lifecycleEnv();
  assert.equal(detach(env).status, 0);
  const { scratch } = await readLock(host);
  const pin = fs.readFileSync(pinPath, "utf8");
  try {
    fs.writeFileSync(pinPath, pin.replace(/"commit": "[0-9a-f]{40}"/, `"commit": "${"0".repeat(40)}"`));
    assert.notEqual(fs.readFileSync(pinPath, "utf8"), pin, "pin was not changed");
    assert.notEqual(run("preview.mjs", ["--path", fixture("fixture-mode"), "--no-build", "--detach"], env).status, 0, "the stale pin must still block new instances");
    const stop = run("stop.mjs", [], env);
    assert.equal(stop.status, 0, stop.stderr);
  } finally {
    fs.writeFileSync(pinPath, pin);
  }
  assert.deepEqual(marks(), ["setup", "teardown"]);
  assert.ok(!fs.existsSync(scratch));
  await noInstance();
});

test("re-pinning while a detached preview runs elsewhere does not allow a second instance", async () => {
  const { env } = lifecycleEnv();
  assert.equal(detach(env).status, 0);
  const currentFile = path.join(cacheDir, "current.json");
  const previous = fs.existsSync(currentFile) ? fs.readFileSync(currentFile) : null;
  const second = path.join(cacheDir, "local-aaaaaaaaaaaa");
  const gitDir = path.join(cacheDir, "git");
  try {
    const add = spawnSync("git", ["--git-dir", gitDir, "worktree", "add", "--detach", "--force", second, host.commit], { encoding: "utf8" });
    assert.equal(add.status, 0, add.stderr);
    fs.symlinkSync(path.join(host.dir, "node_modules"), path.join(second, "node_modules"));
    fs.writeFileSync(path.join(second, ".lh-harness-ready.json"), JSON.stringify(currentEnv(second, host.commit)));
    fs.writeFileSync(currentFile, JSON.stringify({ dir: second, commit: host.commit, source: "local", pinCommit: host.commit }));
    const again = detach(env);
    assert.equal(again.status, 8, again.stderr.slice(-2000));
  } finally {
    if (previous) fs.writeFileSync(currentFile, previous);
    else fs.rmSync(currentFile, { force: true });
    spawnSync("git", ["--git-dir", gitDir, "worktree", "remove", "--force", second]);
    fs.rmSync(second, { recursive: true, force: true });
  }
  assert.equal(run("stop.mjs", [], env).status, 0);
  await noInstance();
});

test("stale lock: a dead instance is cleaned by plugin:stop and by the next preview; foreign instances are never touched", async () => {
  assert.equal(detach().status, 0);
  const first = (await readLock(host)).scratch;
  process.kill(-(await lockPid()), "SIGKILL");
  await new Promise((r) => setTimeout(r, 1500));
  const stop = run("stop.mjs", []);
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(stop.stderr, /dead instance/);
  assert.ok(!fs.existsSync(first));
  await noInstance();

  assert.equal(detach().status, 0);
  const second = (await readLock(host)).scratch;
  process.kill(-(await lockPid()), "SIGKILL");
  await new Promise((r) => setTimeout(r, 1500));
  const again = detach();
  assert.equal(again.status, 0, again.stderr.slice(-3000));
  assert.match(again.stderr, /dead instance/);
  assert.ok(!fs.existsSync(second), "stale scratch must be reaped");
  assert.notEqual((await readLock(host)).scratch, second);

  const session = path.join((await readLock(host)).scratch, "harness-session.json");
  const saved = fs.readFileSync(session);
  fs.rmSync(session);
  const refused = run("stop.mjs", []);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not started by this harness/);
  assert.ok(fs.existsSync(path.dirname(session)), "a foreign instance must not be stopped");
  assert.equal(run("restart.mjs", ["--path", fixture("fixture-mode"), "--no-build"]).status, 2);
  fs.writeFileSync(session, saved);
  assert.equal(run("stop.mjs", []).status, 0);
  await noInstance();
});
