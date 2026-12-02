import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { redactSensitiveText } from "../core/assistant-context.ts";
import { buildLocalExecInvocation, buildLocalShellEnv, resolveLocalWorkingDirectory } from "./local-shell.ts";
import type { ConnectionProfile } from "../types/connection.ts";
import { getActiveConnection } from "./connection-manager.ts";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_CHARS = 12_000;
const MAX_EXEC_BUFFER = 1024 * 1024;

export interface TargetCommandResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  target?: string;
  error?: string;
}

export function buildDockerEndpointArgs(profile: { endpoint?: string; contextName?: string }): string[] {
  if (profile.contextName) return ["--context", profile.contextName];
  if (profile.endpoint?.startsWith("unix://") || profile.endpoint?.startsWith("npipe://")) {
    return ["-H", profile.endpoint];
  }
  if (profile.endpoint && profile.endpoint !== "unix:///var/run/docker.sock") {
    throw new Error("Direct Docker TCP is blocked. Configure TLS in a named Docker context and select that context.");
  }
  return [];
}

export function buildSshTransportArgs(
  profile: {
    host: string;
    port: number;
    username: string;
    authMethod: "key" | "password";
    keyPath?: string;
  },
  knownHostsPath: string,
  options: { interactive: boolean },
): string[] {
  const args = [
    ...(options.interactive ? ["-tt"] : ["-T"]),
    "-p", String(profile.port),
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${knownHostsPath}`,
    "-o", "GlobalKnownHostsFile=none",
  ];
  if (!options.interactive || profile.authMethod !== "password") {
    args.push("-o", "BatchMode=yes");
  }
  if (profile.keyPath) {
    args.push("-i", profile.keyPath.replace(/^~(?=$|[\\/])/, homedir()));
  }
  args.push(`${profile.username}@${profile.host}`);
  return args;
}

export async function createVerifiedKnownHosts(
  profile: Extract<ConnectionProfile, { type: "ssh" }>,
): Promise<{ path: string; directory: string }> {
  const expectedFingerprint = profile.knownHostFingerprint;
  if (!expectedFingerprint) {
    throw new Error("SSH host fingerprint is missing. Verify the host key in the connection manager before connecting.");
  }

  const { stdout } = await execFileAsync("ssh-keyscan", [
    "-p", String(profile.port), "-t", "ed25519,rsa,ecdsa", profile.host,
  ], { timeout: 10_000 });
  const entries = stdout.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("#"));
  if (entries.length === 0) throw new Error("Could not retrieve the SSH host key for verification.");

  const directory = await mkdtemp(join(tmpdir(), "shelldesk-ssh-"));
  const scanPath = join(directory, "scan.pub");
  const knownHostsPath = join(directory, "known_hosts");
  try {
    for (const entry of entries) {
      await writeFile(scanPath, `${entry}\n`, { encoding: "utf8", mode: 0o600 });
      const { stdout: result } = await execFileAsync("ssh-keygen", ["-l", "-f", scanPath, "-E", "sha256"], { timeout: 5_000 });
      const fingerprint = result.trim().split(/\s+/)[1];
      if (fingerprint === expectedFingerprint) {
        await writeFile(knownHostsPath, `${entry}\n`, { encoding: "utf8", mode: 0o600 });
        return { path: knownHostsPath, directory };
      }
    }
    throw new Error("SSH host key has changed. Verify the new fingerprint in the connection manager before reconnecting.");
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function truncateAndRedact(value: string): string {
  const clean = redactSensitiveText(value);
  if (clean.length <= MAX_OUTPUT_CHARS) return clean;
  return `${clean.slice(0, MAX_OUTPUT_CHARS)}\n... [output truncated to ${MAX_OUTPUT_CHARS} characters]`;
}

export async function executeTargetCommand(
  dataDirectory: string,
  command: string,
  options?: { containerId?: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<TargetCommandResult> {
  const trimmed = command.trim();
  if (!trimmed) {
    return { ok: false, exitCode: -1, stdout: "", stderr: "", error: "Command cannot be empty." };
  }

  const active = getActiveConnection();
  if (!active) {
    return { ok: false, exitCode: -1, stdout: "", stderr: "", error: "No active Docker or SSH connection." };
  }

  const timeoutMs = Math.min(Math.max(1_000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS);

  if (active.type === "docker") {
    if (active.profile.type !== "docker") {
      return { ok: false, exitCode: -1, stdout: "", stderr: "", error: "Active profile is not a Docker profile." };
    }
    const containerId = options?.containerId?.trim() || active.meta?.containerId?.trim();
    if (!containerId) {
      return {
        ok: false,
        exitCode: -1,
        stdout: "",
        stderr: "",
        error: "No Docker container is selected for the active terminal session.",
      };
    }

    let endpointArgs: string[];
    try {
      endpointArgs = buildDockerEndpointArgs(active.profile);
    } catch (error) {
      return { ok: false, exitCode: -1, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) };
    }

    const args = [...endpointArgs, "exec", containerId, "sh", "-lc", trimmed];
    return runChild("docker", args, `Docker · ${containerId}`, timeoutMs, options?.signal);
  }

  if (active.type === "local") {
    if (active.profile.type !== "local") {
      return { ok: false, exitCode: -1, stdout: "", stderr: "", error: "Active profile is not a local shell profile." };
    }
    const invocation = buildLocalExecInvocation(trimmed, active.profile.shellPath);
    const cwd = resolveLocalWorkingDirectory(active.profile.workingDirectory);
    return new Promise((resolve) => {
      execFile(
        invocation.file,
        invocation.args,
        {
          cwd,
          env: buildLocalShellEnv(),
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          signal: options?.signal,
        },
        (error, stdout, stderr) => {
          const exitCode = typeof error?.code === "number" ? error.code : error ? -1 : 0;
          resolve({
            ok: !error,
            exitCode,
            stdout: truncateAndRedact(stdout ?? ""),
            stderr: truncateAndRedact(stderr ?? ""),
            target: `Locale · ${active.profile.displayName}`,
            error: error ? truncateAndRedact(error.message) : undefined,
          });
        },
      );
    });
  }

  if (active.profile.type !== "ssh") {
    return { ok: false, exitCode: -1, stdout: "", stderr: "", error: "Active profile is not an SSH profile." };
  }

  let knownHosts: { path: string; directory: string };
  try {
    knownHosts = await createVerifiedKnownHosts(active.profile);
  } catch (error) {
    return { ok: false, exitCode: -1, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) };
  }

  try {
    const remoteCommand = active.profile.initialDirectory
      ? `cd ${JSON.stringify(active.profile.initialDirectory)} && ${trimmed}`
      : trimmed;
    const args = [...buildSshTransportArgs(active.profile, knownHosts.path, { interactive: false }), remoteCommand];
    const result = await runChild(
      "ssh",
      args,
      `SSH · ${active.profile.username}@${active.profile.host}`,
      timeoutMs,
      options?.signal,
    );
    if (!result.ok && active.profile.authMethod === "password" && /permission denied|publickey|password/i.test(result.stderr)) {
      return {
        ...result,
        error: "Non-interactive command execution requires SSH key or ssh-agent authentication.",
      };
    }
    return result;
  } finally {
    await rm(knownHosts.directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function runChild(
  binary: string,
  args: string[],
  target: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TargetCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      timeout: timeoutMs,
      maxBuffer: MAX_EXEC_BUFFER,
      signal,
    });
    return {
      ok: true,
      exitCode: 0,
      stdout: truncateAndRedact(stdout ?? ""),
      stderr: truncateAndRedact(stderr ?? ""),
      target,
    };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      killed?: boolean;
    };
    const exitCode = typeof err.code === "number" ? err.code : -1;
    const stdout = truncateAndRedact(err.stdout ?? "");
    const stderr = truncateAndRedact(err.stderr ?? "");
    const message = err.killed
      ? `Command timed out after ${Math.round(timeoutMs / 1000)}s.`
      : err.message;
    return {
      ok: false,
      exitCode,
      stdout,
      stderr,
      target,
      error: message,
    };
  }
}
