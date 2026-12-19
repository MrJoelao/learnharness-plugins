#!/usr/bin/env node
/**
 * Start an isolated LearnHarness instance with one plugin loaded, for manual or agent-driven preview.
 *
 *   npm run plugin:preview -- [<plugin-id>] [--path <dir>] [--scenario <id>] [--surface <id>]
 *                             [--no-build] [--detach] [--json]
 *
 * Foreground by default: Ctrl+C stops the instance through the host's own handler.
 * --detach leaves it running (stop with `npm run plugin:stop`, rebuild with `npm run plugin:restart`); scenario
 * `teardown` is not run for detached sessions. A failure after launch (scenario setup, unknown surface) stops the instance.
 * The scenario env is kept in the scratch, so `plugin:restart` restarts with it.
 * Exit codes: 0 ok, 1 failure, 2 usage, 3/4/5 host (bundle / activation / readiness), 6 build, 7 validation.
 */
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { requireHost, startArgs, startInstance, stopInstance } from "./lib/launcher.mjs";
import { ExitError, main, preparePlugin } from "./lib/plugin.mjs";
import { describeHost } from "./lib/pure.mjs";
import { describeExit, EXIT, modesToOpen } from "./lib/preview-pure.mjs";
import { loadScenario, prepareSession, runHook } from "./lib/scenario.mjs";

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

function printBlock({ host, plugin, launch, surfaces, scenario, detach }) {
  const lines = [
    "",
    `Host      ${describeHost(host)}`,
    `Plugin    ${plugin.id}${scenario ? `  (scenario: ${scenario.def.id})` : ""}`,
    `Open      ${launch.url}`,
    ...surfaces.map((s) => `Surface   ${s.id.padEnd(12)} ${s.kind.padEnd(8)} ${s.url}`),
    `Scratch   ${launch.scratch}`,
    detach ? `Stop      npm run plugin:stop -- ${launch.scratch}` : "Stop      Ctrl+C in this terminal",
    `Browser   npm run plugin:browser -- open ${surfaces[0]?.url ?? launch.url}`,
    "",
  ];
  console.error(lines.join("\n"));
}

await main(async () => {
  const { plugin, harness } = await preparePlugin({ id: positionals[0], pathArg: values.path, noBuild: values["no-build"], log });
  const host = requireHost();
  const scenario = await loadScenario(harness, values.scenario).catch((e) => { throw new ExitError(e.message, EXIT.USAGE); });
  const env = scenario?.def.env;
  const open = modesToOpen({ harness, surfaceId: values.surface, scenario: scenario?.def });
  const opts = { pluginDir: plugin.dir, open };

  let launch;
  let child = null;
  let exited = null;
  let stopping = false;
  let session;
  const shutdown = async (sig) => {
    if (session && scenario) await runHook(scenario, "teardown", session.ctx).catch((e) => log(`teardown failed: ${e.message}`));
    child?.kill(sig);
  };
  if (values.detach) launch = await startInstance(host, opts, env);
  else {
    child = spawn(process.execPath, [`${host.dir}/scripts/ui/cli.mjs`, ...startArgs("dev", opts)], { cwd: host.dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
    exited = new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { stopping = true; shutdown(sig); });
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
  }

  try {
    const restart = async () => { throw new Error("ctx.restart() is not available in preview; use --detach and `npm run plugin:restart`"); };
    session = await prepareSession({ plugin, harness, launch, scenario, surfaceId: values.surface, restart, log });
    await runHook(scenario, "setup", session.ctx);
  } catch (error) {
    if (child) { stopping = true; await shutdown("SIGINT"); await exited; }
    else stopInstance(host, launch.scratch);
    throw error;
  }

  const summary = { url: launch.url, surfaces: session.surfaces.map(({ id, kind, url }) => ({ id, kind, url })), scratch: launch.scratch, pid: launch.pid, plugin: plugin.id, scenario: scenario?.def.id ?? null };
  if (values.json) console.log(JSON.stringify(summary));
  else printBlock({ host, plugin, launch, surfaces: session.surfaces, scenario, detach: values.detach });
  if (values.detach) return;
  const code = await exited;
  process.exit(stopping && [129, 130, 143].includes(code) ? 0 : code);
});
