/**
 * Terminal session manager – Node.js backend (Task 2).
 *
 * Transport decisions:
 *  - Docker: `docker exec -it <container> <shell>` via child_process.
 *    node-pty wraps the exec call for proper TTY + resize support.
 *  - SSH: node-pty spawns `ssh -tt <host>`; OpenSSH handles password prompts
 *    in the terminal when password authentication is selected.
 *
 * Streaming:
 *  - Backend → Frontend: ctx.events.emit("term-data", TermDataPayload)
 *  - Frontend → Backend: ctx.handle("term-input", SendInputInput)
 *
 * Session lifecycle:
 *  - Sessions are keyed by a generated UUID.
 *  - Closing a session kills the pty process and removes it from the map.
 *  - Plugin deactivation kills all remaining sessions.
 */

import { isSafeId } from "../core/safe-id.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import type {
  SessionId,
  TerminalSession,
  CreateSessionInput,
  CreateSessionResult,
  ResizeSessionInput,
  SendInputInput,
  CloseSessionInput,
  CloseConnectionInput,
  GetSessionInput,
  ListSessionsResult,
  TermDataPayload,
  TermStatusPayload,
} from "../types/terminal.ts";
import {
  TOPIC_TERM_DATA,
  TOPIC_TERM_STATUS,
} from "../types/terminal.ts";
import type { ConnectionProfile } from "../types/connection.ts";
import { getActiveConnection } from "./connection-manager.ts";
import { createSingleFlight } from "../core/single-flight.ts";
import { targetIdentity } from "../core/terminal-reattach.ts";
import { buildDockerEndpointArgs, DOCKER_CLI_NOT_FOUND, optionLikeError } from "../core/connection-logic.ts";
import { buildSshTransportArgs, cdCommand, createVerifiedKnownHosts, forgetRejectedHostKey, sshKeepAliveArgs } from "./target-exec.ts";
import {
  buildLocalPtyArgs,
  buildLocalShellEnv,
  ptyExecutable,
  resolveLocalShell,
  resolveLocalWorkingDirectory,
  sanitizeChildEnv,
  bashRcfile,
  usesBashRcfile,
} from "./local-shell.ts";
import { sshConfigOrEmpty } from "./ssh-config.ts";
import { connectionKey, openControlSocket } from "./ssh-multiplex.ts";
import { chmodSync, rmSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { promisify } from "node:util";

/* ------------------------------------------------------------------ */
/* Types                                                                */
/* ------------------------------------------------------------------ */

const MAX_SCROLLBACK_BYTES = 128 * 1024;

interface LiveSession {
  meta: TerminalSession;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pty: any; // node-pty ITerminalChildProcess — imported dynamically
  cleanup: () => void;
  scrollbackChunks: string[];
  scrollbackBytes: number;
  /** Output chunks emitted so far. */
  seq: number;
}

export function appendScrollback(
  session: Pick<LiveSession, "scrollbackChunks" | "scrollbackBytes">,
  chunk: string,
  maxBytes = MAX_SCROLLBACK_BYTES,
): void {
  if (!chunk) return;
  const chunkBytes = Buffer.byteLength(chunk, "utf8");
  session.scrollbackChunks.push(chunk);
  session.scrollbackBytes += chunkBytes;
  while (session.scrollbackBytes > maxBytes && session.scrollbackChunks.length > 1) {
    const removed = session.scrollbackChunks.shift()!;
    session.scrollbackBytes -= Buffer.byteLength(removed, "utf8");
  }
}

export function backendWorkingDirectory(): string {
  return homedir();
}

/**
 * Use Bash history when the container has Bash; preserve sh-only images. Bash reads the exit-code
 * hook from a heredoc on fd 3 so nothing is written into the container; without /dev/fd it starts unhooked.
 */
export function dockerExecArgs(containerId: string): string[] {
  const shellBootstrap = [
    // Containers often set no locale; an image that sets its own keeps it. A glibc image
    // without C.UTF-8 would warn on every command, so leave it alone there.
    `[ -n "$LANG" ] || { command -v locale >/dev/null 2>&1 && ! locale -a 2>/dev/null | grep -qiE '^C\\.utf-?8$'; } || export LANG=C.UTF-8`,
    "if command -v bash >/dev/null 2>&1; then",
    "if [ -e /dev/fd/0 ]; then exec bash --rcfile /dev/fd/3 -i 3<<'SHELLDESK_RC'",
    `exec 3<&-\n${bashRcfile("interactive")}SHELLDESK_RC`,
    "fi",
    "exec bash -i",
    "fi",
    "printf '\\r\\nShellDesk: Bash is not installed; arrow-key command history is unavailable in this container.\\r\\n'",
    "exec sh -i",
  ].join("\n");
  return ["exec", "-it", containerId, "sh", "-c", shellBootstrap];
}

/** node-pty does not throw for a missing binary (the child just exits 1), so check first. */
async function isDockerCliMissing(): Promise<boolean> {
  try {
    await promisify(execFile)("docker", ["--version"], { env: sanitizeChildEnv(), timeout: 8000, windowsHide: true });
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Build SSH args; host verification is enforced through the temporary known_hosts file. */
function sshArgs(profile: {
  host: string;
  port: number;
  username: string;
  authMethod: "key" | "password";
  keyPath?: string;
  initialDirectory?: string;
}, knownHostsPath: string, config: Map<string, string>, keepAlive: string[], controlPath: string | undefined): string[] {
  const args = buildSshTransportArgs(profile, knownHostsPath, {
    interactive: true,
    keepAlive,
    config,
    controlPath,
    remoteCommand: !!profile.initialDirectory,
  });
  if (profile.initialDirectory) {
    args.push(`${cdCommand(profile.initialDirectory)} && exec $SHELL -l`);
  }
  return args;
}

/**
 * LearnHarness cloud sync restores plugin files without their mode, and without
 * the executable bit on node-pty's spawn-helper every macOS spawn fails.
 */
export function restoreSpawnHelperMode(ptyRoot: string, platform = process.platform, arch = process.arch): void {
  if (platform !== "darwin") return;
  for (const directory of [`prebuilds/darwin-${arch}`, "build/Release", "build/Debug"]) {
    try {
      chmodSync(join(ptyRoot, directory, "spawn-helper"), 0o755);
    } catch {
      // Absent in this layout, or read-only: node-pty reports any real failure on spawn.
    }
  }
}

/* ------------------------------------------------------------------ */
/* Profile persistence helpers (reuse Task 1 storage format)           */
/* ------------------------------------------------------------------ */

async function readProfile(
  dataDirectory: string,
  profileId: string
): Promise<ConnectionProfile | null> {
  try {
    const raw = await readFile(join(dataDirectory, "cm-profiles.json"), "utf-8");
    const profiles = JSON.parse(raw) as ConnectionProfile[];
    return profiles.find((p) => p.id === profileId) ?? null;
  } catch {
    return null;
  }
}

interface PtyCommand {
  file: string;
  args: string[];
  name: string;
  cwd: string;
  /** Removes the temporary files the process needs. */
  cleanup?: () => void;
}

/** What to run for a session of `profile`. */
async function prepareCommand(
  profile: ConnectionProfile,
  containerId: string | undefined,
  workspaceId: string | undefined,
): Promise<PtyCommand | { error: string }> {
  if (profile.type === "docker") {
    if (!containerId) return { error: "containerId is required for Docker sessions." };
    const optionError = optionLikeError({ containerId });
    if (optionError) return { error: optionError.message };
    if (await isDockerCliMissing()) return { error: DOCKER_CLI_NOT_FOUND };
    return {
      file: "docker",
      // Build docker CLI args with endpoint or context
      args: [...buildDockerEndpointArgs(profile, process.env), ...dockerExecArgs(containerId)],
      name: "xterm-color",
      cwd: backendWorkingDirectory(),
    };
  }
  if (profile.type === "local") {
    const shell = resolveLocalShell(profile.shellPath);
    const local = { file: shell, name: "xterm-256color", cwd: resolveLocalWorkingDirectory(profile.workingDirectory) };
    if (!usesBashRcfile(shell)) return { ...local, args: buildLocalPtyArgs(shell) };
    const directory = await mkdtemp(join(tmpdir(), "shelldesk-rc-"));
    const cleanup = () => rmSync(directory, { recursive: true, force: true });
    const rcfile = join(directory, "bashrc");
    try {
      await writeFile(rcfile, bashRcfile("login"), { mode: 0o600 });
    } catch (error) {
      cleanup();
      throw error;
    }
    return { ...local, args: buildLocalPtyArgs(shell, process.platform, rcfile), cleanup };
  }
  const knownHosts = await createVerifiedKnownHosts(profile);
  const config = await sshConfigOrEmpty(profile);
  const keepAlive = await sshKeepAliveArgs(profile, config);
  // Sharing is an extra: without it batch commands connect on their own, as before.
  const socket = await openControlSocket(connectionKey(workspaceId, profile)).catch(() => undefined);
  return {
    file: "ssh",
    args: sshArgs(profile, knownHosts.path, config, keepAlive, socket?.path),
    name: "xterm-color",
    cwd: backendWorkingDirectory(),
    cleanup: () => {
      socket?.close();
      rmSync(knownHosts.directory, { recursive: true, force: true });
    },
  };
}

/* ------------------------------------------------------------------ */
/* Backend registration                                                 */
/* ------------------------------------------------------------------ */

export function registerTerminalManagerHandlers(
  ctx: PluginBackendContext
): () => void {
  const sessions = new Map<SessionId, LiveSession>();
  const unregFns: Array<() => void> = [];

  // Import node-pty lazily (native addon, not available in browser bundle).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  let pty: typeof import("node-pty");
  try {
    // `__dirname` exists only in the bundled backend.cjs, next to vendor/node-pty.
    if (typeof __dirname === "string") restoreSpawnHelperMode(join(__dirname, "vendor", "node-pty"));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    pty = require("node-pty") as typeof import("node-pty");
  } catch (error) {
    // The native addon does not match this system. Register stubs that say why.
    const reason = error instanceof Error ? error.message : String(error);
    const stubErr = { ok: false as const, error: `node-pty could not be loaded: ${reason}` };
    for (const name of [
      "term-create-session",
      "term-attach-session",
      "term-input",
      "term-resize",
      "term-close-session",
      "term-close-connection",
      "term-get-session",
      "term-list-sessions",
    ] as const) {
      unregFns.push(ctx.handle(name, async () => stubErr));
    }
    return () => { for (const fn of unregFns) fn(); };
  }

  /* -- term-create-session ----------------------------------------- */
  let disposed = false;
  // Bumped when a connection is closed, so creations still running for it spawn nothing.
  const closedConnections = new Map<string, number>();
  const closeKey = (profileId: string, workspaceId?: string) => JSON.stringify([profileId, workspaceId ?? null]);
  const closeGeneration = (profileId: string, workspaceId?: string) =>
    (closedConnections.get(closeKey(profileId)) ?? 0) + (closedConnections.get(closeKey(profileId, workspaceId)) ?? 0);
  const createOnce = createSingleFlight<string, CreateSessionResult>();

  async function createSession(
    input: CreateSessionInput,
    profile: ConnectionProfile,
    cancelled: () => boolean,
  ): Promise<CreateSessionResult> {
    const { connectionType, workspaceId, containerId, cols = 80, rows = 24 } = input;
    const sessionId = randomUUID() as SessionId;

    let ptyProcess: ReturnType<typeof pty.spawn>;
    let cleanup = () => {};
    const failed = (err: unknown): CreateSessionResult => {
      cleanup();
      return { ok: false, error: `Failed to start terminal: ${err instanceof Error ? err.message : String(err)}` };
    };

    try {
      const command = await prepareCommand(profile, containerId, workspaceId);
      if ("error" in command) return { ok: false, error: command.error };
      cleanup = command.cleanup ?? cleanup;
      // Preparing can be slow: a session spawned now would have nobody to end it.
      if (cancelled()) {
        cleanup();
        return { ok: false, error: "The connection was closed." };
      }
      ptyProcess = pty.spawn(ptyExecutable(command.file), command.args, {
        name: command.name,
        cols,
        rows,
        cwd: command.cwd,
        env: buildLocalShellEnv(),
      });
    } catch (err) {
      return failed(err);
    }

    const session: TerminalSession = {
      id: sessionId,
      workspaceId,
      connectionType,
      profile,
      containerTarget: containerId,
      status: "starting",
      cols,
      rows,
      createdAt: new Date().toISOString(),
    };

    const live: LiveSession = {
      meta: session,
      pty: ptyProcess,
      cleanup,
      scrollbackChunks: [],
      scrollbackBytes: 0,
      seq: 0,
    };
    sessions.set(sessionId, live);

    // Stream PTY output → frontend via plugin-message event bus
    ptyProcess.onData((data: string) => {
      appendScrollback(live, data);
      if (profile.type === "ssh") forgetRejectedHostKey(profile, data);
      const payload: TermDataPayload = {
        sessionId,
        data: Buffer.from(data, "utf8").toString("base64"),
        seq: ++live.seq,
      };
      ctx.events.emit(TOPIC_TERM_DATA, payload);
    });

    ptyProcess.onExit(({ exitCode }: { exitCode: number; signal?: number }) => {
      cleanup();
      const live2 = sessions.get(sessionId);
      if (live2) {
        live2.meta.status = exitCode === 0 ? "closed" : "error";
        live2.meta.closedAt = new Date().toISOString();
        if (exitCode !== 0) {
          live2.meta.errorMessage = `Process exited with code ${exitCode}`;
        }
      }
      sessions.delete(sessionId);

      const payload: TermStatusPayload = {
        sessionId,
        status: exitCode === 0 ? "closed" : "error",
        errorMessage: exitCode !== 0 ? `Exited with code ${exitCode}` : undefined,
      };
      ctx.events.emit(TOPIC_TERM_STATUS, payload);
    });

    // Mark as ready after PTY spawn (assume ready immediately; SSH may take a moment
    // but we surface that via the first data chunk).
    session.status = "ready";
    const readyPayload: TermStatusPayload = { sessionId, status: "ready" };
    ctx.events.emit(TOPIC_TERM_STATUS, readyPayload);

    return { ok: true, sessionId };
  }

  unregFns.push(
    ctx.handle("term-create-session", async (input: unknown): Promise<CreateSessionResult> => {
      const { connectionType, profileId, workspaceId, containerId } = input as CreateSessionInput;
      const generation = closeGeneration(profileId, workspaceId);
      const cancelled = () => disposed || closeGeneration(profileId, workspaceId) !== generation;

      const activeConnection = getActiveConnection(workspaceId);
      const profile = activeConnection?.profile.id === profileId
        ? activeConnection.profile
        : await readProfile(ctx.dataDirectory, profileId);
      if (!profile) {
        return { ok: false, error: `Profile "${profileId}" not found.` };
      }
      if (profile.type !== connectionType) {
        return {
          ok: false,
          error: `Profile type mismatch: expected "${connectionType}", got "${profile.type}".`,
        };
      }

      // A window reopened during a creation joins it instead of orphaning its session.
      const key = JSON.stringify([generation, workspaceId, profileId, targetIdentity(profile), containerId]);
      return createOnce(key, () => createSession(input as CreateSessionInput, profile, cancelled));
    })
  );

  /* -- term-input --------------------------------------------------- */
  unregFns.push(
    ctx.handle("term-input", (input: unknown) => {
      const { sessionId, data } = input as SendInputInput;
      const live = sessions.get(sessionId);
      if (!live) return { ok: false, error: "Session not found." };
      live.pty.write(data);
      return { ok: true };
    })
  );

  /* -- term-resize -------------------------------------------------- */
  unregFns.push(
    ctx.handle("term-resize", (input: unknown) => {
      const { sessionId, cols, rows } = input as ResizeSessionInput;
      const live = sessions.get(sessionId);
      if (!live) return { ok: false, error: "Session not found." };
      try {
        live.pty.resize(cols, rows);
      } catch {
        // Windows refuses to resize a process that has just exited.
        return { ok: false, error: "Session has exited." };
      }
      live.meta.cols = cols;
      live.meta.rows = rows;
      return { ok: true };
    })
  );

  /* -- term-close-session ------------------------------------------ */
  function closeSession(live: LiveSession): void {
    try {
      live.pty.kill();
    } catch {
      // ignore
    }
    // The exit event may not arrive before the app quits.
    live.cleanup();
    live.meta.status = "closed";
    live.meta.closedAt = new Date().toISOString();
    sessions.delete(live.meta.id);
  }

  unregFns.push(
    ctx.handle("term-close-session", (input: unknown) => {
      const { sessionId } = input as CloseSessionInput;
      const live = sessions.get(sessionId);
      if (!live) return { ok: false, error: "Session not found." };
      closeSession(live);
      return { ok: true };
    })
  );

  /* -- term-close-connection --------------------------------------- */
  // Disconnect: only that workspace's sessions. No workspaceId: the profile was deleted, so no workspace can reach them.
  unregFns.push(
    ctx.handle("term-close-connection", (input: unknown) => {
      const { profileId, workspaceId } = input as CloseConnectionInput;
      if (workspaceId !== undefined && !isSafeId(workspaceId)) throw new Error("Invalid workspaceId.");
      const key = closeKey(profileId, workspaceId);
      closedConnections.set(key, (closedConnections.get(key) ?? 0) + 1);
      for (const live of [...sessions.values()]) {
        if (live.meta.profile.id !== profileId) continue;
        if (workspaceId === undefined || live.meta.workspaceId === workspaceId) closeSession(live);
      }
      return { ok: true };
    })
  );

  /* -- term-attach-session ------------------------------------------ */
  unregFns.push(
    ctx.handle("term-attach-session", (input: unknown) => {
      const { sessionId } = input as GetSessionInput;
      const live = sessions.get(sessionId);
      if (!live) return { ok: false, error: "Session not found." };
      const scrollbackBase64 = live.scrollbackChunks.length > 0
        ? Buffer.from(live.scrollbackChunks.join(""), "utf8").toString("base64")
        : "";
      return { ok: true, session: live.meta, scrollbackBase64, seq: live.seq };
    })
  );

  /* -- term-get-session --------------------------------------------- */
  unregFns.push(
    ctx.handle("term-get-session", (input: unknown) => {
      const { sessionId } = input as GetSessionInput;
      const live = sessions.get(sessionId);
      return live ? { ok: true, session: live.meta } : { ok: false, error: "Session not found." };
    })
  );

  /* -- term-list-sessions ------------------------------------------ */
  unregFns.push(
    ctx.handle("term-list-sessions", (): ListSessionsResult => {
      return { sessions: [...sessions.values()].map((l) => l.meta) };
    })
  );

  // Deactivation cleanup: kill all sessions
  const deactivate = () => {
    disposed = true;
    for (const live of [...sessions.values()]) closeSession(live);
    for (const fn of unregFns) fn();
  };

  ctx.signal.addEventListener("abort", deactivate, { once: true });
  return deactivate;
}
