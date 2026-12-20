#!/usr/bin/env node
/**
 * Generic UI checks plus the plugin's own tests, against an isolated instance, with evidence.
 *
 *   npm run test:ui -- [<plugin-id>] [--path <dir>] [--scenario <id>] [--surface <id>] [--no-build]
 *                      [--allow-unverified] [--stop-preview]
 *                      [--a11y-strict] [--update-evidence]
 *                      [--viewport desktop,small,mobile|all] [--visual] [--update-baseline]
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
import { inAppErrors, launchBrowser, openSurface, pluginContent, screenshot, setTheme, warmUpSurface, watchPage } from "./lib/browser.mjs";
import { hostModule, repoRoot } from "./lib/host.mjs";
import { HostError, requireHost, restartInstance, startInstance, stopInstance } from "./lib/launcher.mjs";
import { ensureFree } from "./lib/lifecycle.mjs";
import { devPath, ExitError, main, preparePlugin } from "./lib/plugin.mjs";
import { childEnv, EXIT, sanitizeEvidence } from "./lib/preview-pure.mjs";
import { parseTestSummary, spawnOwned } from "./lib/test-process.mjs";
import { loadScenario, prepareSession, runHook, runTeardown } from "./lib/scenario.mjs";
import { checkAccessibility, checkLayout, escapeCloses, focusInDialog, keyboardInPlugin, visualCompare } from "./lib/ui-checks.mjs";
import { describeFinding, resolveViewports } from "./lib/uicheck-pure.mjs";
import { SurfaceError, classifySurface, coverageOf, formatSurfaceReport, verdictOf, verdictPasses } from "./lib/surfaces.mjs";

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
    viewport: { type: "string" },
    visual: { type: "boolean" },
    "update-baseline": { type: "boolean" },
  },
});
const log = (m) => console.error(`[test:ui] ${m}`);

await main(async () => {
  const { plugin, harness, bundle } = await preparePlugin({ id: positionals[0], pathArg: values.path, noBuild: values["no-build"], log });
  const host = requireHost();
  const scenario = await loadScenario(harness, values.scenario).catch((e) => { throw new ExitError(e.message, EXIT.USAGE); });
  const replacedTeardownError = await ensureFree(host, { replace: values["stop-preview"], log });
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const evidenceDir = path.join(repoRoot, "artifacts", "plugin-ui", plugin.id, runId);
  fs.mkdirSync(evidenceDir, { recursive: true });

  let viewports;
  try {
    viewports = resolveViewports({ flag: values.viewport, configured: harness.viewports });
  } catch (error) {
    throw new ExitError(error.message, EXIT.USAGE);
  }
  const report = { plugin: plugin.id, runId, scenario: scenario?.def.id ?? null, host: { commit: host.commit, version: JSON.parse(fs.readFileSync(path.join(host.dir, "package.json"), "utf8")).version }, startedAt: new Date().toISOString(), pluginUi: null, coverage: null, surfaces: [], checks: [], axe: {}, layout: {}, hostIssues: [], viewports: viewports.map((v) => v.name), visual: values.visual || values["update-baseline"] ? { mode: values["update-baseline"] ? "update-baseline" : "compare", ...harness.visual } : null, tests: null, stop: null, ok: false };
  let launch = null;
  const clean = (text) => sanitizeEvidence(text, { scratch: launch?.scratch, hostDir: host.dir, pluginDir: plugin.dir, home: os.homedir() });
  const record = (id, surface, theme, status, detail = "", viewport) => {
    report.checks.push({ id, surface, theme, ...(viewport && { viewport }), status, detail: clean(detail) });
    const lines = clean(detail).split("\n").filter(Boolean);
    const shown = status === "PASS" ? (id === "axe" ? lines.slice(0, 1) : []) : lines.slice(0, 4);
    log(`${status} ${surface ?? "-"}${theme ? `/${theme}` : ""}${viewport ? `@${viewport}` : ""} ${id}${shown.length ? `: ${shown[0]}` : ""}${shown.slice(1).map((l) => `\n    ${l}`).join("")}${lines.length > shown.length && shown.length > 1 ? `\n    ... ${lines.length - shown.length} more (report.json)` : ""}`);
  };
  const check = (id, surface, theme, ok, detail = "") => record(id, surface, theme, ok ? "PASS" : "FAIL", detail);
  const writeReport = () => {
    if (session) {
      report.surfaces = session.all.map((s) => ({ id: s.id, kind: s.kind, source: s.source, ...classifySurface({ surface: s, selected: session.surfaces.some((x) => x.id === s.id), checks: report.checks }) }));
      report.pluginUi = verdictOf(report.surfaces);
      report.coverage = coverageOf(report.surfaces);
    }
    report.ok = report.checks.every((c) => c.status !== "FAIL") && (report.stop ?? 0) === 0 && (report.pluginUi === null ? false : verdictPasses(report.pluginUi, { allowUnverified: values["allow-unverified"] }));
    const safeReport = sanitizeEvidence(report, { scratch: launch?.scratch, hostDir: host.dir, pluginDir: plugin.dir, home: os.homedir() });
    safeReport.host.commit = report.host.commit;
    fs.writeFileSync(path.join(evidenceDir, "report.json"), `${JSON.stringify(safeReport, null, 2)}\n`);
    fs.writeFileSync(path.join(evidenceDir, "axe.json"), `${JSON.stringify(sanitizeEvidence(report.axe, { scratch: launch?.scratch, hostDir: host.dir, pluginDir: plugin.dir, home: os.homedir() }), null, 2)}\n`);
  };

  if (replacedTeardownError) check("replaced-instance-teardown", null, null, false, `the replaced preview's scenario teardown failed: ${replacedTeardownError.stack ?? replacedTeardownError.message}`);

  let session = null;
  let browser = null;
  let previewDir = null;
  let starting = null;
  const testRun = { run: null, timedOut: false };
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
    const visualOn = Boolean(report.visual);
    // First viewport = primary: both themes, a11y, keyboard, dialog focus. Others: dark only, layout and screenshot.
    const runs = testable.length ? viewports.flatMap((vp, i) => (i === 0 ? ["dark", "light"] : ["dark"]).map((theme) => ({ vp, theme, primary: i === 0 }))) : [];
    // Warm-up mounts each surface once before any measured visit, so first-run plugin state is consumed here;
    // a surface that never renders costs up to the warm-up budget extra, and still fails in its measured visits.
    for (const surface of testable) {
      const page = await browser.newPage();
      await warmUpSurface(page, surface, plugin.id);
      await page.close();
    }
    for (const theme of ["dark", "light"]) {
      if (!runs.some((r) => r.theme === theme)) continue;
      const themeId = await setTheme(session.ctx.api, theme);
      for (const { vp, primary } of runs.filter((r) => r.theme === theme)) {
        for (const surface of testable) {
          const page = await browser.newPage();
          await page.setViewport({ width: vp.width, height: vp.height });
          const seen = watchPage(page, hostCheck, origin);
          const rec = (id, status, detail) => record(id, surface.id, theme, status, detail, primary ? undefined : vp.name);
          const at = (id, ok, detail) => rec(id, ok ? "PASS" : "FAIL", detail);
          try {
            const res = await openSurface(page, surface, plugin.id);
            at("load", !res || res.status() < 400, `status ${res?.status()}`);
            const dialogFocused = surface.kind === "settings" && primary && theme === "dark" ? await focusInDialog(page) : null;
            const errors = await inAppErrors(page, hostCheck);
            at("no-plugin-error", !errors.length, errors.join("\n"));
            const content = await pluginContent(page, surface, bundle.name);
            if (theme === "dark" && primary) rec("plugin-content", content.status, content.detail);
            else if (content.status === "FAIL") at("plugin-content", false, content.detail);
            const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
            at("theme-applied", isDark === (theme === "dark"), `theme ${themeId}, html.dark=${isDark}`);
            await screenshot(page, evidenceDir, primary ? `${surface.id}-${theme}` : `${surface.id}-${vp.name}-${theme}`);
            if (visualOn) {
              const v = await visualCompare(page, { plugin, surface, viewport: vp.name, theme, visual: harness.visual, update: values["update-baseline"], evidenceDir });
              rec("visual", v.status, v.detail);
            }
            if (primary) {
              const a11y = await checkAccessibility(page, surface, host.dir);
              (report.axe[surface.id] ??= {})[theme] = { plugin: a11y.plugin, host: a11y.host };
              for (const h of a11y.host) report.hostIssues.push({ source: "a11y", surface: surface.id, theme, id: h.id, impact: h.impact, nodes: h.nodes });
              const strict = values["a11y-strict"] && a11y.blocking.length;
              rec("axe", strict ? "FAIL" : "PASS", `plugin: ${a11y.plugin.length} violation(s), ${a11y.blocking.length} serious/critical${a11y.blocking.length && !values["a11y-strict"] ? " (report-only without --a11y-strict)" : ""}; host: ${a11y.host.length} (non-blocking)${a11y.plugin.length ? `\n${a11y.plugin.map((v) => `${v.id} [${v.impact}] ${v.targets[0]}`).join("\n")}` : ""}`);
            }
            if (primary && theme === "dark") {
              const kb = await keyboardInPlugin(page, surface);
              rec("keyboard", kb.status, kb.detail);
            }
            if (theme === "dark") {
              const layout = await checkLayout(page, surface);
              (report.layout[surface.id] ??= {})[vp.name] = { plugin: layout.plugin, host: layout.host };
              for (const h of layout.host) report.hostIssues.push({ source: "layout", surface: surface.id, viewport: vp.name, id: h.kind, detail: describeFinding(h) });
              rec("layout", layout.ok ? "PASS" : "FAIL", `${layout.plugin.length} plugin finding(s), ${layout.host.length} host (non-blocking)${layout.plugin.length ? `\n${layout.plugin.map(describeFinding).join("\n")}` : ""}`);
            }
            if (dialogFocused !== null) {
              const closes = await escapeCloses(page);
              rec("dialog-focus", dialogFocused && closes ? "PASS" : "FAIL", `${dialogFocused ? "focus inside the dialog" : "focus NOT inside the dialog"}; Escape ${closes ? "closed" : "did not close"} it`);
            }
          } catch (error) {
            at("load", false, error.message);
            await screenshot(page, evidenceDir, `${surface.id}-${vp.name}-${theme}-failure`).catch(() => undefined);
          }
          at("console-errors", !seen.consoleErrors.length, seen.consoleErrors.join("\n"));
          at("http-errors", !seen.badResponses.length && !seen.failedRequests.length, [...seen.badResponses, ...seen.failedRequests].join("\n"));
          at("page-errors", !seen.pageErrors.length, seen.pageErrors.join("\n"));
          await page.close().catch(() => undefined);
        }
      }
    }
    if (testable.length) await setTheme(session.ctx.api, "dark");
    await browser?.close();
    browser = null;

    previewDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-preview-"));
    const previewJson = path.join(previewDir, "preview.json");
    fs.writeFileSync(previewJson, JSON.stringify({ url: launch.url, scratch: launch.scratch, pid: launch.pid, plugin, hostDir: host.dir, scenario: scenario?.def.id ?? null, surfaces: session.all.filter((s) => s.url).map(({ id, kind, url, workspaceId, ready }) => ({ id, kind, url, workspaceId, ready })), evidenceDir }));
    await runPluginTests({ harness, plugin, host, launch, previewJson, evidenceDir, report, check, record, clean, testRun, scenario });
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
  console.error(`\nevidence: ${evidenceDir}\nresult: ${report.ok ? "PASS" : "FAIL"} (${report.checks.filter((c) => c.status === "FAIL").length} failed, ${report.checks.filter((c) => c.status === "SKIPPED").length} skipped, of ${report.checks.length} checks${report.pluginUi === "unverified" && !report.ok ? "; plugin UI unverified, pass --allow-unverified to accept" : ""})`);
  process.exit(bootCode || (report.ok ? 0 : 1));
});

function testsTimeoutMs() {
  return Number(process.env.LH_HARNESS_TESTS_TIMEOUT_MS) > 0 ? Number(process.env.LH_HARNESS_TESTS_TIMEOUT_MS) : 600_000;
}

/** Stop the plugin-test process group we spawned (signalled even when the leader already exited) and wait for it. */
async function stopTestChild({ run }) {
  await run?.stop();
}

async function runPluginTests({ harness, plugin, host, launch, previewJson, evidenceDir, report, check, record, clean, testRun, scenario }) {
  const files = [];
  const skipped = [];
  for (const entry of harness.tests) {
    const matched = fs.globSync(entry.path, { cwd: harness.devDir }).map((f) => devPath(harness, `./${f}`));
    if (!matched.length) check("tests-glob", null, null, false, `"${entry.path}" matches no files in dev/`);
    else if (entry.requires.includes("network") && process.env.LH_HARNESS_ALLOW_EXTERNAL !== "1") {
      skipped.push(...matched);
      record("plugin-tests-network", null, null, "SKIPPED", `${entry.path}: set LH_HARNESS_ALLOW_EXTERNAL=1 to run`);
    } else files.push(...matched);
  }
  report.tests = { files: files.map((f) => path.relative(plugin.dir, f)), skipped: skipped.map((f) => path.relative(plugin.dir, f)), exitCode: null };
  if (!files.length) return;
  const parentEnv = childEnv();
  const env = {
    ...parentEnv,
    ...scenario?.def.env,
    ...(report.scenario && { LH_SCENARIO: report.scenario }),
    LH_PREVIEW_JSON: previewJson,
    LH_PREVIEW_URL: launch.url,
    LH_EVIDENCE_DIR: evidenceDir,
    LH_HOST_DIR: host.dir,
    LH_TESTKIT: path.join(repoRoot, "harness", "testkit.mjs"),
  };
  let out = "";
  testRun.run = spawnOwned(process.execPath, ["--test", "--test-concurrency=1", ...files], { cwd: plugin.dir, env, onData: (c) => { out += c; process.stderr.write(c); } });
  const limit = testsTimeoutMs();
  const timer = setTimeout(() => { testRun.timedOut = true; stopTestChild(testRun); }, limit);
  const code = await testRun.run.result;
  clearTimeout(timer);
  fs.writeFileSync(path.join(evidenceDir, "tests.log"), clean(out));
  report.tests.exitCode = code;
  const { pass, skipped: skippedCount, todo, tests } = parseTestSummary(out);
  const counts = `${tests} test(s): ${pass} passed, ${skippedCount} skipped, ${todo} todo`;
  check("plugin-tests", null, null, code === 0 && pass > 0 && !testRun.timedOut, testRun.timedOut ? `plugin tests timed out after ${limit / 1000}s and were killed (LH_HARNESS_TESTS_TIMEOUT_MS)` : `node --test exited ${code}, ${counts}${code === 0 && pass === 0 ? " (at least one test must pass)" : ""}; see tests.log`);
}
