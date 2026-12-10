import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { redactSensitiveText } from "../core/redact.ts";
import { buildDockerEndpointArgs, DOCKER_CLI_NOT_FOUND, HOST_KEY_CHANGED, optionLikeError, sshOptionLikeError } from "../core/connection-logic.ts";
import { forgetHostKey, hostVerificationArgs, verifiedHostKey, writeKnownHosts } from "./host-keys.ts";
import { buildLocalExecInvocation, buildLocalShellEnv, resolveLocalWorkingDirectory, sanitizeChildEnv } from "./local-shell.ts";
import { connectionKey, controlArgs, masterControlPath } from "./ssh-multiplex.ts";
import { batchSshEnv, sshConfigArgs, sshConfigOrEmpty, sshOverrideArgs, sshPortArgs, type SshTarget } from "./ssh-config.ts";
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

export function buildSshTransportArgs(
  profile: {
    host: string;
    port: number;
    username: string;
    keyPath?: string;
  },
  knownHostsPath: string,
  options: {
    interactive: boolean;
    keepAlive?: string[];
    /** `sshConfigOrEmpty` of the profile. */
    config?: Map<string, string>;
    /** The caller appends a command to an interactive session; the others always have one. */
    remoteCommand?: boolean;
    /** Control socket shared with the terminal, which is its master. */
    controlPath?: string;
  },
): string[] {
  const args = [
    ...sshConfigArgs(),
    ...(options.interactive ? ["-tt"] : ["-T"]),
    ...sshPortArgs(profile.port),
    // Also pins the direct connection a batch command makes when no master is listening.
    ...hostVerificationArgs(knownHostsPath),
    ...controlArgs(options.controlPath, options.interactive),
    ...sshOverrideArgs(options.config ?? new Map(), { remoteCommand: !options.interactive || !!options.remoteCommand }),
  ];
  // A terminal can answer password and key passphrase prompts; batch mode would refuse them.
  if (!options.interactive) {
    // A forwarding of ssh_config would fail next to the terminal that already holds its port.
    args.push("-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes");
    // Nobody asked for a LocalCommand on this machine when the assistant runs a command.
    args.push("-o", "PermitLocalCommand=no");
  }
  if (profile.keyPath) {
    args.push("-i", profile.keyPath.replace(/^~(?=$|[\\/])/, homedir()));
  }
  args.push(...(options.keepAlive ?? []));
  // OpenSSH keeps reading options after the destination unless "--" came first, so a
  // remote command such as "-oProxyCommand=…" would otherwise run on this machine.
  args.push("--", `${profile.username}@${profile.host}`);
  return args;
}

const KEEPALIVE_INTERVAL = 30;
const KEEPALIVE_COUNT = 3;

/**
 * Without keepalives a session that died during sleep stays frozen. Command-line
 * options beat ssh_config, so ask ssh first and keep a setting that is as strict.
 */
export async function sshKeepAliveArgs(profile: SshTarget, known?: Map<string, string>): Promise<string[]> {
  // No answer from `ssh -G` leaves the map empty: use the defaults.
  const config = known ?? await sshConfigOrEmpty(profile);
  const value = (name: string) => Number(config.get(name) ?? 0);
  const detection = value("serveraliveinterval") * value("serveralivecountmax");
  if (detection > 0 && detection <= KEEPALIVE_INTERVAL * KEEPALIVE_COUNT) return [];
  return ["-o", `ServerAliveInterval=${KEEPALIVE_INTERVAL}`, "-o", `ServerAliveCountMax=${KEEPALIVE_COUNT}`];
}

/** `cd` into `directory` on the remote POSIX shell, with nothing in it expanded. */
export function cdCommand(directory: string): string {
  return `cd '${directory.replaceAll("'", "'\\''")}'`;
}

export async function createVerifiedKnownHosts(
  profile: Extract<ConnectionProfile, { type: "ssh" }>,
): Promise<{ path: string; directory: string }> {
  const optionError = sshOptionLikeError(profile);
  if (optionError) throw new Error(optionError.message);

  const expectedFingerprint = profile.knownHostFingerprint;
  if (!expectedFingerprint) {
    throw new Error("SSH host fingerprint is missing. Verify the host key in the connection manager before connecting.");
  }

  const check = await verifiedHostKey(profile, {
    fingerprint: expectedFingerprint,
    type: profile.knownHostKeyType,
  });
  if (check.status === "failed") throw new Error(check.error);
  if (check.status === "changed") throw new Error(HOST_KEY_CHANGED);
  return writeKnownHosts(check.key);
}

/** The server no longer matches the cached key: the next connection must scan again. */
export function forgetRejectedHostKey(profile: Extract<ConnectionProfile, { type: "ssh" }>, output: string): void {
  if (profile.knownHostFingerprint && output.includes("Host key verification failed")) {
    forgetHostKey(profile, profile.knownHostFingerprint);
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
  options?: { containerId?: string; workspaceId?: string; timeoutMs?: number; signal?: AbortSignal; login?: boolean },
): Promise<TargetCommandResult> {
  const trimmed = command.trim();
  if (!trimmed) {
    return { ok: false, exitCode: -1, stdout: "", stderr: "", error: "Command cannot be empty." };
  }

  const active = getActiveConnection(options?.workspaceId);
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

    const optionError = optionLikeError({ containerId });
    if (optionError) {
      return { ok: false, exitCode: -1, stdout: "", stderr: "", error: optionError.message };
    }

    let endpointArgs: string[];
    try {
      endpointArgs = buildDockerEndpointArgs(active.profile, process.env);
    } catch (error) {
      return { ok: false, exitCode: -1, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) };
    }

    const args = [...endpointArgs, "exec", containerId, "sh", options?.login === false ? "-c" : "-lc", trimmed];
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
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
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
      ? `${cdCommand(active.profile.initialDirectory)} && ${trimmed}`
      : trimmed;
    const config = await sshConfigOrEmpty(active.profile);
    // A logged-in terminal of this connection lets password profiles run commands too.
    const controlPath = masterControlPath(connectionKey(options?.workspaceId, active.profile));
    const args = [...buildSshTransportArgs(active.profile, knownHosts.path, { interactive: false, config, controlPath }), remoteCommand];
    const result = await runChild(
      "ssh",
      args,
      `SSH · ${active.profile.username}@${active.profile.host}`,
      timeoutMs,
      options?.signal,
      batchSshEnv(),
    );
    forgetRejectedHostKey(active.profile, result.stderr);
    // ssh reserves 255 for its own failures: the command did not run on the target.
    if (result.exitCode !== 255) return result;
    const passwordRefused = active.profile.authMethod === "password" && /permission denied|publickey|password/i.test(result.stderr);
    return {
      ...result,
      exitCode: -1,
      error: passwordRefused
        ? "With password authentication, commands run only while the SSH terminal of this connection is open and logged in. Open the terminal and log in, or use an SSH key or ssh-agent."
        : `SSH could not reach the target: ${result.stderr.trim().split("\n").at(-1) || result.error}`,
    };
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
  env = sanitizeChildEnv(),
): Promise<TargetCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      env,
      timeout: timeoutMs,
      maxBuffer: MAX_EXEC_BUFFER,
      windowsHide: true,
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
      : binary === "docker" && err.code === "ENOENT"
        ? DOCKER_CLI_NOT_FOUND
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
