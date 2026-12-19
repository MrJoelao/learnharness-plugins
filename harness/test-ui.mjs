#!/usr/bin/env node
/**
 * Generic UI checks plus the plugin's own tests, against an isolated instance, with evidence.
 *
 *   npm run test:ui -- [<plugin-id>] [--path <dir>] [--scenario <id>] [--surface <id>] [--no-build]
 *                      [--allow-unverified] [--stop-preview]
 *                      [--a11y-strict] [--update-evidence]
 *
 * Evidence: artifacts/plugin-ui/<plugin-id>/<run-id>/ (report.json, screenshots, axe.json, server.log, tests.log),
 * written before the instance is stopped (and again after it). Exit 0 all passed, 1 any failure, else the codes of plugin:preview.
 * One instance per checkout: a live preview makes test:ui exit 8 without touching it; --stop-preview stops it first (scenario
 * teardown runs, its data is deleted). A dead instance left behind is cleaned up automatically.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { inAppErrors, keyboardSmoke, launchBrowser, openSurface, pluginContent, runAxe, screenshot, setTheme, watchPage } from "./lib/browser.mjs";
import { hostModule, repoRoot } from "./lib/host.mjs";
import { HostError, requireHost, restartInstance, startInstance, stopInstance } from "./lib/launcher.mjs";
import { ensureFree } from "./lib/lifecycle.mjs";
import { devPath, ExitError, main, preparePlugin } from "./lib/plugin.mjs";
import { EXIT, sanitize } from "./lib/preview-pure.mjs";
import { loadScenario, prepareSession, runHook, runTeardown } from "./lib/scenario.mjs";
import { SurfaceError, classifySurface, formatSurfaceReport, verdictOf, verdictPasses } from "./lib/surfaces.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    path: { type: "string" },
    scenario: { type: "string" },
    surface: { type: "string" },
    "allow-unverified": { type: "boolean" },
    "stop-preview": { type: "boolean" },
    "no-build": { type: "boolean" },
    "a11y-strict": { type: "boolean" },
    "update-evidence": { type: "boolean" },
  },
});
const log = (m) => console.error(`[test:ui] ${m}`);
const STRICT_IMPACTS = ["serious", "critical"];

await main(async () => {
  const { plugin, harness, bundle } = await preparePlugin({ id: positionals[0], pathArg: values.path, noBuild: values["no-build"], log });
  const host = requireHost();
  const scenario = await loadScenario(harness, values.scenario).catch((e) => { throw new ExitError(e.message, EXIT.USAGE); });
  await ensureFree(host, { replace: values["stop-preview"], log });
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const evidenceDir = path.join(repoRoot, "artifacts", "plugin-ui", plugin.id, runId);
  fs.mkdirSync(evidenceDir, { recursive: true });

  const report = { plugin: plugin.id, runId, scenario: scenario?.def.id ?? null, host: { commit: host.commit }, startedAt: new Date().toISOString(), pluginUi: null, surfaces: [], checks: [], axe: {}, tests: null, stop: null, ok: false };
  let launch = null;
  const clean = (text) => sanitize(text, { scratch: launch?.scratch, hostDir: host.dir, pluginDir: plugin.dir, home: os.homedir() });
  const check = (id, surface, theme, ok, detail = "") => {
    report.checks.push({ id, surface, theme, status: ok ? "PASS" : "FAIL", detail: clean(detail) });
    log(`${ok ? "PASS" : "FAIL"} ${surface ?? "-"}${theme ? `/${theme}` : ""} ${id}${detail && !ok ? `: ${clean(detail).split("\n")[0]}` : ""}`);
  };
  const writeReport = () => {
    if (session) {
      report.surfaces = session.all.map((s) => ({ id: s.id, kind: s.kind, source: s.source, ...classifySurface({ surface: s, selected: session.surfaces.some((x) => x.id === s.id), checks: report.checks }) }));
      report.pluginUi = verdictOf(report.surfaces);
    }
    report.ok = report.checks.every((c) => c.status !== "FAIL") && (report.stop ?? 0) === 0 && (report.pluginUi === null ? false : verdictPasses(report.pluginUi, { allowUnverified: values["allow-unverified"] }));
    fs.writeFileSync(path.join(evidenceDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(path.join(evidenceDir, "axe.json"), `${JSON.stringify(report.axe, null, 2)}\n`);
  };

  let session = null;
  let browser = null;
  let previewDir = null;
  let starting = null;
  const testRun = { child: null, exited: null, timedOut: false };
  let finalizing = null;
  const finalize = () => (finalizing ??= (async () => {
    try {
      await browser?.close().catch(() => undefined);
      await stopTestChild(testRun);
      if (launch) {
        try {
          const tail = fs.readFileSync(path.join(launch.scratch, "server.log"), "utf8").split("\n").slice(-200).join("\n");
          fs.writeFileSync(path.join(evidenceDir, "server.log"), clean(tail));
        } catch { /* no log */ }
      }
      writeReport();
    } finally {
      if (session && scenario) {
        const failure = await runTeardown(scenario, session.ctx, log);
        if (failure) check("scenario-teardown", null, null, false, failure.stack ?? failure.message);
      }
      if (launch) report.stop = stopInstance(host, launch.scratch);
      if (previewDir) fs.rmSync(previewDir, { recursive: true, force: true });
      writeReport();
    }
  })());
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, async () => {
      await starting?.catch(() => undefined); // the host CLI got the signal too (runCli forwards it) and stops its own instance
      await finalize().catch(() => undefined);
      process.exit(130);
    });
  }

  let bootCode = 0;
  try {
    try {
      starting = startInstance(host, { pluginDir: plugin.dir, open: [] }, { env: scenario?.def.env, owner: { pid: process.pid, mode: "test-ui" }, plugin, scenario }).then((l) => { launch = l; });
      await starting;
    } catch (error) {
      check("boot", null, null, false, error.message);
      bootCode = error instanceof HostError ? error.exitCode : 1;
      throw error;
    }
    check("boot", null, null, true);
    const restart = async () => { launch = await restartInstance(host, launch.scratch, plugin.dir); return launch; };
    try {
      session = await prepareSession({ plugin, harness, bundle, launch, scenario, surfaceId: values.surface, restart, log });
    } catch (error) {
      check("surfaces", null, null, false, error.message);
      bootCode = error instanceof SurfaceError ? EXIT.USAGE : 0;
      throw error;
    }
    try {
      await runHook(scenario, "setup", session.ctx);
      if (scenario) check("scenario-setup", null, null, true);
    } catch (error) {
      check("scenario-setup", null, null, false, error.stack ?? error.message);
      throw error;
    }

    const hostCheck = await hostModule(host, "scripts/ui/check.mjs");
    const origin = new URL(launch.url).origin;
    const testable = session.surfaces.filter((s) => s.url && !s.problem);
    if (testable.length) browser = await launchBrowser(host.dir);
    else log("no openable UI surface selected: skipping browser checks");
    for (const theme of testable.length ? ["dark", "light"] : []) {
      const themeId = await setTheme(session.ctx.api, theme);
      for (const surface of testable) {
        const page = await browser.newPage();
        const seen = watchPage(page, hostCheck, origin);
        const at = (id, ok, detail) => check(id, surface.id, theme, ok, detail);
        try {
          const res = await openSurface(page, surface, plugin.id);
          at("load", !res || res.status() < 400, `status ${res?.status()}`);
          const errors = await inAppErrors(page, hostCheck);
          at("no-plugin-error", !errors.length, errors.join("\n"));
          const content = await pluginContent(page, surface, bundle.name);
          if (theme === "dark") report.checks.push({ id: "plugin-content", surface: surface.id, theme, status: content.status, detail: clean(content.detail) });
          if (content.status === "FAIL") at("plugin-content", false, content.detail);
          const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
          at("theme-applied", isDark === (theme === "dark"), `theme ${themeId}, html.dark=${isDark}`);
          await screenshot(page, evidenceDir, `${surface.id}-${theme}`);
          if (theme === "dark") {
            const kb = await keyboardSmoke(page);
            at("keyboard", kb.ok, kb.detail);
            const violations = await runAxe(page, host.dir);
            report.axe[surface.id] = violations.map((v) => ({ ...v, targets: v.targets.map(clean) }));
            const blocking = violations.filter((v) => STRICT_IMPACTS.includes(v.impact));
            at("axe", !(values["a11y-strict"] && blocking.length), `${violations.length} violation(s), ${blocking.length} serious/critical${values["a11y-strict"] ? "" : " (report-only)"}`);
          }
        } catch (error) {
          at("load", false, error.message);
        }
        at("console-errors", !seen.consoleErrors.length, seen.consoleErrors.join("\n"));
        at("http-errors", !seen.badResponses.length && !seen.failedRequests.length, [...seen.badResponses, ...seen.failedRequests].join("\n"));
        at("page-errors", !seen.pageErrors.length, seen.pageErrors.join("\n"));
        await page.close().catch(() => undefined);
      }
    }
    if (testable.length) await setTheme(session.ctx.api, "dark");
    await browser?.close();
    browser = null;

    previewDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-preview-"));
    const previewJson = path.join(previewDir, "preview.json");
    fs.writeFileSync(previewJson, JSON.stringify({ url: launch.url, scratch: launch.scratch, pid: launch.pid, plugin, hostDir: host.dir, scenario: scenario?.def.id ?? null, surfaces: session.all.filter((s) => s.url).map(({ id, kind, url, workspaceId, ready }) => ({ id, kind, url, workspaceId, ready })), evidenceDir }));
    await runPluginTests({ harness, plugin, host, launch, previewJson, evidenceDir, report, check, clean, testRun });
  } catch (error) {
    if (!report.checks.some((c) => c.status === "FAIL")) check("run", null, null, false, error.stack ?? error.message);
    log(`aborted: ${clean(error.message)}`);
  } finally {
    await finalize();
  }
  if (values["update-evidence"]) {
    const latest = path.join(repoRoot, "artifacts", "plugin-ui", plugin.id, "latest");
    fs.rmSync(latest, { recursive: true, force: true });
    fs.cpSync(evidenceDir, latest, { recursive: true });
  }
  console.error(`\n${formatSurfaceReport({ surfaces: report.surfaces, verdict: report.pluginUi ?? "not reached" })}`);
  console.error(`\nevidence: ${evidenceDir}\nresult: ${report.ok ? "PASS" : "FAIL"} (${report.checks.filter((c) => c.status === "FAIL").length} failed of ${report.checks.length}${report.pluginUi === "unverified" && !report.ok ? "; plugin UI unverified, pass --allow-unverified to accept" : ""})`);
  process.exit(bootCode || (report.ok ? 0 : 1));
});

function testsTimeoutMs() {
  return Number(process.env.LH_HARNESS_TESTS_TIMEOUT_MS) > 0 ? Number(process.env.LH_HARNESS_TESTS_TIMEOUT_MS) : 600_000;
}

/** Kill the plugin-test process group we spawned and wait for it. */
async function stopTestChild({ child, exited }) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
  kill("SIGTERM");
  const timer = setTimeout(() => kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
}

async function runPluginTests({ harness, plugin, host, launch, previewJson, evidenceDir, report, check, clean, testRun }) {
  const files = [];
  const skipped = [];
  for (const entry of harness.tests) {
    const matched = fs.globSync(entry.path, { cwd: harness.devDir }).map((f) => devPath(harness, `./${f}`));
    if (!matched.length) check("tests-glob", null, null, false, `"${entry.path}" matches no files in dev/`);
    else if (entry.requires.includes("network") && process.env.LH_HARNESS_ALLOW_EXTERNAL !== "1") {
      skipped.push(...matched);
      report.checks.push({ id: "plugin-tests-network", surface: null, theme: null, status: "SKIPPED", detail: `${entry.path}: set LH_HARNESS_ALLOW_EXTERNAL=1 to run` });
    } else files.push(...matched);
  }
  report.tests = { files: files.map((f) => path.relative(plugin.dir, f)), skipped: skipped.map((f) => path.relative(plugin.dir, f)), exitCode: null };
  if (!files.length) return;
  const { NODE_TEST_CONTEXT: _nested, ...parentEnv } = process.env;
  const env = {
    ...parentEnv,
    ...(report.scenario && { LH_SCENARIO: report.scenario }),
    LH_PREVIEW_JSON: previewJson,
    LH_PREVIEW_URL: launch.url,
    LH_EVIDENCE_DIR: evidenceDir,
    LH_HOST_DIR: host.dir,
    LH_TESTKIT: path.join(repoRoot, "harness", "testkit.mjs"),
  };
  let out = "";
  const child = spawn(process.execPath, ["--test", "--test-concurrency=1", ...files], { cwd: plugin.dir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (c) => { out += c; process.stderr.write(c); });
  testRun.child = child;
  testRun.exited = new Promise((resolve) => child.on("close", (c) => resolve(c ?? 1)));
  const limit = testsTimeoutMs();
  const timer = setTimeout(() => { testRun.timedOut = true; stopTestChild(testRun); }, limit);
  const code = await testRun.exited;
  clearTimeout(timer);
  fs.writeFileSync(path.join(evidenceDir, "tests.log"), clean(out));
  report.tests.exitCode = code;
  const executed = Number(/^ℹ tests (\d+)/m.exec(out)?.[1] ?? 0);
  check("plugin-tests", null, null, code === 0 && executed > 0 && !testRun.timedOut, testRun.timedOut ? `plugin tests timed out after ${limit / 1000}s and were killed (LH_HARNESS_TESTS_TIMEOUT_MS)` : `node --test exited ${code}, ${executed} test(s) executed; see tests.log`);
}
