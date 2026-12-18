/** Thin wrappers over the host's scripts/ui/cli.mjs (the launcher owns instance lifecycle). */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { cacheDir, hostModule, resolveHost } from "./host.mjs";
import { describeExit } from "./preview-pure.mjs";

export function requireHost() {
  const host = resolveHost();
  if (!host) throw Object.assign(new Error("No host prepared. Run: npm run plugin:setup"), { exitCode: 1 });
  return host;
}

const cli = (host) => path.join(host.dir, "scripts", "ui", "cli.mjs");

const lastJson = (stdout) => {
  for (const line of stdout.trim().split("\n").reverse()) {
    if (line.startsWith("{")) {
      try { return JSON.parse(line); } catch { /* not the ready line */ }
    }
  }
  return null;
};

/**
 * Run a host CLI command to completion. stderr is forwarded (boot progress); stdout is parsed.
 * SIGINT/SIGTERM are forwarded to the child (the host stops its own instance) while it runs.
 */
export function runCli(host, args, { env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli(host), ...args], { cwd: host.dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
    const forward = (sig) => child.kill(sig);
    const sigs = ["SIGINT", "SIGTERM"];
    for (const sig of sigs) process.on(sig, forward);
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.on("close", (code) => {
      for (const sig of sigs) process.off(sig, forward);
      resolve({ code: code ?? 1, stdout, launch: lastJson(stdout) });
    });
  });
}

export const startArgs = (cmd, { pluginDir, open = [] }) => [cmd, "--plugin", pluginDir, ...open.flatMap((m) => ["--open", m]), "--json"];

export class HostError extends Error {
  constructor(code) {
    super(`Host launcher failed (${code}): ${describeExit(code)}`);
    this.exitCode = code;
  }
}

/** Per-scratch harness state (the scratch is deleted on stop, so this lives exactly as long as the instance). */
const sessionFile = (scratch) => path.join(scratch, "harness-session.json");
export const writeSession = (scratch, session) => fs.writeFileSync(sessionFile(scratch), `${JSON.stringify(session)}\n`);
export function readSession(scratch) {
  try { return JSON.parse(fs.readFileSync(sessionFile(scratch), "utf8")); } catch { return null; }
}

/** Detached start; throws HostError on a non-zero exit. The scenario env is persisted for later restarts. */
export async function startInstance(host, opts, env) {
  const r = await runCli(host, startArgs("start", opts), { env });
  if (r.code !== 0 || !r.launch) throw new HostError(r.code || 1);
  writeSession(r.launch.scratch, { env: env ?? {} });
  return r.launch;
}

/** Restart on the same scratch, with the scenario env recorded at start. */
export async function restartInstance(host, scratch, pluginDir) {
  const r = await runCli(host, ["restart", scratch, "--plugin", pluginDir, "--json"], { env: readSession(scratch)?.env });
  if (r.code !== 0 || !r.launch) throw new HostError(r.code || 1);
  return r.launch;
}

export function stopInstance(host, scratch) {
  const r = spawnSync(process.execPath, [cli(host), "stop", scratch], { cwd: host.dir, stdio: ["ignore", 2, 2] });
  return r.status ?? 1;
}

/** The host's single-instance lock; null when no instance is recorded. */
export async function readLock(host) {
  const instance = await hostModule(host, "scripts/ui/instance.mjs");
  return instance.readLock(instance.lockPath(host.dir));
}

export const agentBrowserBin = (host) => path.join(host.dir, "node_modules", ".bin", "agent-browser");
export const sessionName = (scratch) => `lh-${path.basename(scratch).replace(/[^A-Za-z0-9]+/g, "-")}`;

/** The harness's own Agent Browser config: replaces ~/.agent-browser/config.json discovery (autoConnect, cdp, provider, plugins...). */
export function agentBrowserConfig() {
  const file = path.join(cacheDir, "agent-browser.json");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ autoConnect: false })}\n`);
  return file;
}

export const cleanAgentEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("AGENT_BROWSER_")));

/** Close the Agent Browser session bound to a scratch; errors (no session, no binary) are ignored. */
export function closeBrowserSession(host, scratch) {
  const bin = agentBrowserBin(host);
  if (!fs.existsSync(bin)) return;
  spawnSync(bin, ["--config", agentBrowserConfig(), "--session", sessionName(scratch), "close"], { env: cleanAgentEnv(), stdio: "ignore", timeout: 20_000 });
}
