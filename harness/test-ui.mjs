#!/usr/bin/env node
/**
 * Generic UI checks plus the plugin's own tests, against an isolated instance, with evidence.
 *
 *   npm run test:ui -- [<plugin-id>] [--path <dir>] [--scenario <id>] [--no-build]
 *                      [--a11y-strict] [--update-evidence]
 *
 * Evidence: artifacts/plugin-ui/<plugin-id>/<run-id>/ (report.json, screenshots, axe.json, server.log, tests.log),
 * written before the instance is stopped (and again after it). Exit 0 all passed, 1 any failure, else the codes of plugin:preview.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { inAppErrors, launchBrowser, keyboardSmoke, openSurface, runAxe, screenshot, setTheme, watchPage } from "./lib/browser.mjs";
import { hostModule, repoRoot } from "./lib/host.mjs";
import { HostError, requireHost, restartInstance, startInstance, stopInstance } from "./lib/launcher.mjs";
import { devPath, ExitError, main, preparePlugin } from "./lib/plugin.mjs";
import { EXIT, modesToOpen, sanitize } from "./lib/preview-pure.mjs";
import { loadScenario, prepareSession, runHook } from "./lib/scenario.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    path: { type: "string" },
    scenario: { type: "string" },
    "no-build": { type: "boolean" },
    "a11y-strict": { type: "boolean" },
    "update-evidence": { type: "boolean" },
  },
});
const log = (m) => console.error(`[test:ui] ${m}`);
const STRICT_IMPACTS = ["serious", "critical"];

await main(async () => {
  const { plugin, harness } = await preparePlugin({ id: positionals[0], pathArg: values.path, noBuild: values["no-build"], log });
  const host = requireHost();
  const scenario = await loadScenario(harness, values.scenario).catch((e) => { throw new ExitError(e.message, EXIT.USAGE); });
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const evidenceDir = path.join(repoRoot, "artifacts", "plugin-ui", plugin.id, runId);
  fs.mkdirSync(evidenceDir, { recursive: true });

  const report = { plugin: plugin.id, runId, scenario: scenario?.def.id ?? null, host: { commit: host.commit }, startedAt: new Date().toISOString(), checks: [], axe: {}, tests: null, stop: null, ok: false };
  let launch = null;
  const clean = (text) => sanitize(text, { scratch: launch?.scratch, hostDir: host.dir, pluginDir: plugin.dir, home: os.homedir() });
  const check = (id, surface, theme, ok, detail = "") => {
    report.checks.push({ id, surface, theme, status: ok ? "PASS" : "FAIL", detail: clean(detail) });
    log(`${ok ? "PASS" : "FAIL"} ${surface ?? "-"}${theme ? `/${theme}` : ""} ${id}${detail && !ok ? `: ${clean(detail).split("\n")[0]}` : ""}`);
  };
  const writeReport = () => {
    report.ok = report.checks.every((c) => c.status !== "FAIL") && (report.stop ?? 0) === 0;
    fs.writeFileSync(path.join(evidenceDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(path.join(evidenceDir, "axe.json"), `${JSON.stringify(report.axe, null, 2)}\n`);
  };

  let session = null;
  let browser = null;
  let previewDir = null;
  let starting = null;
  const testRun = { child: null, exited: null };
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
      if (session && scenario) await runHook(scenario, "teardown", session.ctx).catch((e) => log(`teardown failed: ${e.message}`));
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
    const open = modesToOpen({ harness, scenario: scenario?.def });
    try {
      starting = startInstance(host, { pluginDir: plugin.dir, open }, scenario?.def.env).then((l) => { launch = l; });
      await starting;
    } catch (error) {
      check("boot", null, null, false, error.message);
      bootCode = error instanceof HostError ? error.exitCode : 1;
      throw error;
    }
    check("boot", null, null, true);
    const restart = async () => { launch = await restartInstance(host, launch.scratch, plugin.dir); return launch; };
    session = await prepareSession({ plugin, harness, launch, scenario, restart, log });
    try {
      await runHook(scenario, "setup", session.ctx);
      if (scenario) check("scenario-setup", null, null, true);
    } catch (error) {
      check("scenario-setup", null, null, false, error.stack ?? error.message);
      throw error;
    }

    const hostCheck = await hostModule(host, "scripts/ui/check.mjs");
    const origin = new URL(launch.url).origin;
    browser = await launchBrowser(host.dir);
    for (const theme of ["dark", "light"]) {
      const themeId = await setTheme(session.ctx.api, theme);
      for (const surface of session.surfaces) {
        const page = await browser.newPage();
        const seen = watchPage(page, hostCheck, origin);
        const at = (id, ok, detail) => check(id, surface.id, theme, ok, detail);
        try {
          const res = await openSurface(page, surface, plugin.id);
          at("load", !res || res.status() < 400, `status ${res?.status()}`);
          const errors = await inAppErrors(page, hostCheck);
          at("no-plugin-error", !errors.length, errors.join("\n"));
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
    await setTheme(session.ctx.api, "dark");
    await browser.close();
    browser = null;

    previewDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-preview-"));
    const previewJson = path.join(previewDir, "preview.json");
    fs.writeFileSync(previewJson, JSON.stringify({ url: launch.url, scratch: launch.scratch, pid: launch.pid, plugin, hostDir: host.dir, scenario: scenario?.def.id ?? null, surfaces: session.all.map(({ id, kind, url, workspaceId, ready }) => ({ id, kind, url, workspaceId, ready })), evidenceDir }));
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
  console.error(`\nevidence: ${evidenceDir}\nresult: ${report.ok ? "PASS" : "FAIL"} (${report.checks.filter((c) => c.status === "FAIL").length} failed of ${report.checks.length})`);
  process.exit(bootCode || (report.ok ? 0 : 1));
});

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
  const code = await testRun.exited;
  fs.writeFileSync(path.join(evidenceDir, "tests.log"), clean(out));
  report.tests.exitCode = code;
  const executed = Number(/^ℹ tests (\d+)/m.exec(out)?.[1] ?? 0);
  check("plugin-tests", null, null, code === 0 && executed > 0, `node --test exited ${code}, ${executed} test(s) executed; see tests.log`);
}
