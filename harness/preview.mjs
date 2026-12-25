#!/usr/bin/env node
/**
 * Start an isolated LearnHarness instance with one plugin loaded, for manual or agent-driven preview.
 *
 *   npm run plugin:preview -- [<plugin-id>] [--path <dir>] [--scenario <id>] [--surface <id>]
 *                             [--no-build] [--detach] [--json]
 *
 * Foreground by default: Ctrl+C stops the instance through the host's own handler. The host CLI runs in its own process
 * group, so the terminal's Ctrl+C reaches only this wrapper, which runs the scenario teardown first (while the instance
 * still serves) and then forwards the signal.
 * --detach leaves it running (stop with `npm run plugin:stop`, which runs the scenario `teardown`; rebuild with
 * `npm run plugin:restart`). A failure after launch (scenario setup, unknown surface) runs teardown and stops the instance.
 * One instance per checkout: a live instance is refused (exit 8), a dead one is cleaned up. The scenario env is kept
 * in the scratch, so `plugin:restart` restarts with it.
 * Exit codes: 0 ok, 1 failure, 2 usage, 3/4/5 host (bundle / activation / readiness), 6 build, 7 validation, 8 instance conflict.
 */
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { closeBrowserSession, requireHost, sessionRecord, startArgs, startInstance, stopInstance, writeSession } from "./lib/launcher.mjs";
import { ensureFree, inspectInstance, reapStale } from "./lib/lifecycle.mjs";
import { ExitError, main, preparePlugin } from "./lib/plugin.mjs";
import { describeHost } from "./lib/pure.mjs";
import { childEnv, describeExit, EXIT } from "./lib/preview-pure.mjs";
import { loadScenario, prepareSession, runHook, runTeardown } from "./lib/scenario.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    path: { type: "string" },
    scenario: { type: "string" },
    surface: { type: "string" },
    "no-build": { type: "boolean" },
    detach: { type: "boolean" },
    json: { type: "boolean" },
  },
});
const log = (m) => console.error(`[plugin:preview] ${m}`);

function printBlock({ host, plugin, launch, surfaces, all, defaultSurface, scenario, detach }) {
  const openable = surfaces.filter((s) => s.url);
  const unopenable = all.filter((s) => !s.url);
  const lines = [
    "",
    `Host      ${describeHost(host)}`,
    `Plugin    ${plugin.id}${scenario ? `  (scenario: ${scenario.def.id})` : ""}`,
    `Open      ${launch.url}`,
    ...openable.map((s) => `Surface   ${s.id.padEnd(16)} ${s.kind.padEnd(8)} ${s.url}${s.id === defaultSurface?.id ? "  (default)" : ""}`),
    ...unopenable.map((s) => `Not open  ${s.id.padEnd(16)} ${s.kind.padEnd(8)} ${s.problem ?? s.reason ?? "not selected"}`),
    ...(all.length ? [] : ["Surface   none: the plugin contributes no UI surfaces"]),
    `Scratch   ${launch.scratch}`,
    detach ? `Stop      npm run plugin:stop -- ${launch.scratch}` : "Stop      Ctrl+C in this terminal",
    `Browser   npm run plugin:browser -- open ${defaultSurface?.url ?? openable[0]?.url ?? launch.url}`,
    "",
  ];
  console.error(lines.join("\n"));
}

await main(async () => {
  const { plugin, harness, bundle } = await preparePlugin({ id: positionals[0], pathArg: values.path, noBuild: values["no-build"], log });
  const host = requireHost();
  const scenario = await loadScenario(harness, values.scenario).catch((e) => { throw new ExitError(e.message, EXIT.USAGE); });
  const env = scenario?.def.env;
  const opts = { pluginDir: plugin.dir, open: [] };
  await ensureFree(host, { log });

  let launch;
  let child = null;
  let exited = null;
  let stopping = false;
  let session;
  let teardownFailed = false;
  let tornDown = false;
  const teardown = async () => {
    if (tornDown || !session || !scenario) return;
    tornDown = true;
    teardownFailed = !!(await runTeardown(scenario, session.ctx, log));
  };
  const shutdown = async (sig) => {
    stopping = true;
    await teardown();
    child?.kill(sig);
  };
  const owner = { pid: process.pid, mode: values.detach ? "detached" : "foreground" };
  if (values.detach) launch = await startInstance(host, opts, { env, owner, plugin, scenario });
  else {
    child = spawn(process.execPath, [`${host.dir}/scripts/ui/cli.mjs`, ...startArgs("dev", opts)], { cwd: host.dir, env: { ...childEnv(), ...env }, stdio: ["ignore", "pipe", "inherit"], detached: true });
    exited = new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { shutdown(sig); });
    launch = await new Promise((resolve) => {
      let buf = "";
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        const line = buf.split("\n").find((l) => l.startsWith("{") && l.includes('"scratch"'));
        if (line) resolve(JSON.parse(line));
      });
      exited.then(() => resolve(null));
    });
    if (!launch) throw new ExitError(`Host launcher failed: ${describeExit(await exited)}`, await exited);
    writeSession(launch.scratch, sessionRecord({ owner, plugin, scenario, env, launch }));
  }

  try {
    const restart = async () => { throw new Error("ctx.restart() is not available in preview; use --detach and `npm run plugin:restart`"); };
    session = await prepareSession({ plugin, harness, bundle, launch, scenario, surfaceId: values.surface, restart, log });
    writeSession(launch.scratch, { surfaces: session.all.filter((s) => s.url).map(({ id, kind, url, workspaceId, ready }) => ({ id, kind, url, workspaceId, ready })) });
    await runHook(scenario, "setup", session.ctx);
  } catch (error) {
    await teardown();
    if (child) { stopping = true; child.kill("SIGINT"); await exited; }
    else stopInstance(host, launch.scratch);
    closeBrowserSession(host, launch.scratch);
    throw error;
  }

  const summary = { url: launch.url, surfaces: session.surfaces.filter((s) => s.url).map(({ id, kind, url }) => ({ id, kind, url })), notOpened: session.all.filter((s) => !s.url).map(({ id, kind, problem, reason }) => ({ id, kind, reason: problem ?? reason ?? "not selected" })), defaultSurface: session.defaultSurface?.id ?? null, scratch: launch.scratch, pid: launch.pid, plugin: plugin.id, scenario: scenario?.def.id ?? null };
  if (values.json) console.log(JSON.stringify(summary));
  else printBlock({ host, plugin, launch, surfaces: session.surfaces, all: session.all, defaultSurface: session.defaultSurface, scenario, detach: values.detach });
  if (values.detach) return;
  const code = await exited;
  if (!stopping) log(`the instance exited on its own (${describeExit(code)}); cleaning up`);
  closeBrowserSession(host, launch.scratch);
  const left = await inspectInstance(host);
  if (left.state === "stale") await reapStale(host, left);
  process.exit(teardownFailed ? 1 : stopping && [129, 130, 143].includes(code) ? 0 : code);
});
