/** Thin wrappers over the host's scripts/ui/cli.mjs (the launcher owns instance lifecycle). */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { resolveHost } from "./host.mjs";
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

/** Run a host CLI command to completion. stderr is forwarded (boot progress); stdout is parsed. */
export function runCli(host, args, { env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli(host), ...args], { cwd: host.dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, launch: lastJson(stdout) }));
  });
}

/** The host treats a directory holding manifest.json as the bundle itself, so a source root must hand over its dist/. */
export const bundleDir = (pluginDir) => (fs.existsSync(path.join(pluginDir, "dist", "manifest.json")) ? path.join(pluginDir, "dist") : pluginDir);

export const startArgs = (cmd, { pluginDir, open = [] }) => [cmd, "--plugin", bundleDir(pluginDir), ...open.flatMap((m) => ["--open", m]), "--json"];

export class HostError extends Error {
  constructor(code) {
    super(`Host launcher failed (${code}): ${describeExit(code)}`);
    this.exitCode = code;
  }
}

/** Detached start; throws HostError on a non-zero exit. */
export async function startInstance(host, opts, env) {
  const r = await runCli(host, startArgs("start", opts), { env });
  if (r.code !== 0 || !r.launch) throw new HostError(r.code || 1);
  return r.launch;
}

export async function restartInstance(host, scratch, pluginDir) {
  const r = await runCli(host, ["restart", scratch, "--plugin", bundleDir(pluginDir), "--json"]);
  if (r.code !== 0 || !r.launch) throw new HostError(r.code || 1);
  return r.launch;
}

export function stopInstance(host, scratch) {
  const r = spawnSync(process.execPath, [cli(host), "stop", scratch], { cwd: host.dir, stdio: ["ignore", 2, 2] });
  return r.status ?? 1;
}

/** The host's single-instance lock (<git-dir>/lh-ui-instance.json); null when no instance is recorded. */
export function readLock(host) {
  const g = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: host.dir, encoding: "utf8" });
  if (g.status !== 0) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(g.stdout.trim(), "lh-ui-instance.json"), "utf8"));
  } catch {
    return null;
  }
}

export const agentBrowserBin = (host) => path.join(host.dir, "node_modules", ".bin", "agent-browser");
export const sessionName = (scratch) => `lh-${path.basename(scratch).replace(/[^A-Za-z0-9]+/g, "-")}`;
