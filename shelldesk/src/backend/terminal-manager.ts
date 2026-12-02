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
import { buildDockerEndpointArgs, buildSshTransportArgs, createVerifiedKnownHosts } from "./target-exec.ts";
import {
  buildLocalPtyArgs,
  buildLocalShellEnv,
  resolveLocalShell,
  resolveLocalWorkingDirectory,
} from "./local-shell.ts";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

/* ------------------------------------------------------------------ */
/* Types                                                                */
/* ------------------------------------------------------------------ */

const MAX_SCROLLBACK_BYTES = 128 * 1024;

interface LiveSession {
  meta: TerminalSession;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pty: any; // node-pty ITerminalChildProcess — imported dynamically
  scrollbackChunks: string[];
  scrollbackBytes: number;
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

/** Use Bash history when the container has Bash; preserve sh-only images. */
function dockerExecArgs(containerId: string): string[] {
  const shellBootstrap = [
    "if command -v bash >/dev/null 2>&1; then exec bash -i; fi",
    "printf '\\r\\nShellDesk: Bash is not installed; arrow-key command history is unavailable in this container.\\r\\n'",
    "exec sh -i",
  ].join("; ");
  return ["exec", "-it", containerId, "sh", "-c", shellBootstrap];
}

/** Build SSH args; host verification is enforced through the temporary known_hosts file. */
function sshArgs(profile: {
  host: string;
  port: number;
  username: string;
  authMethod: "key" | "password";
  keyPath?: string;
  initialDirectory?: string;
}, knownHostsPath: string): string[] {
  const args = buildSshTransportArgs(profile, knownHostsPath, { interactive: true });
  if (profile.initialDirectory) {
    args.push(`cd ${JSON.stringify(profile.initialDirectory)} && exec $SHELL -l`);
  }
  return args;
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
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    pty = require("node-pty") as typeof import("node-pty");
  } catch {
    // node-pty is a native addon not available in test environments.
    // Register stub handlers that return a clear error.
    const stubErr = { ok: false as const, error: "node-pty not available in this environment." };
    for (const name of [
      "term-create-session",
      "term-attach-session",
      "term-send-input",
      "term-resize-session",
      "term-close-session",
      "term-list-sessions",
    ] as const) {
      unregFns.push(ctx.handle(name, async () => stubErr));
    }
    return () => { for (const fn of unregFns) fn(); };
  }

  /* -- term-create-session ----------------------------------------- */
  unregFns.push(
    ctx.handle("term-create-session", async (input: unknown): Promise<CreateSessionResult> => {
      const { connectionType, profileId, containerId, cols = 80, rows = 24 } =
        input as CreateSessionInput;

      const activeConnection = getActiveConnection();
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

      const sessionId = randomUUID() as SessionId;

      let ptyProcess: ReturnType<typeof pty.spawn>;
      let cleanupSshHostFiles = async () => {};

      try {
        if (connectionType === "docker") {
          if (!containerId) {
            return { ok: false, error: "containerId is required for Docker sessions." };
          }
          if (profile.type !== "docker") {
            return { ok: false, error: "Profile is not a Docker profile." };
          }

          const dockerArgs = dockerExecArgs(containerId);

          // Build docker CLI args with endpoint or context
          const finalArgs = [...buildDockerEndpointArgs(profile), ...dockerArgs];

          ptyProcess = pty.spawn("docker", finalArgs, {
            name: "xterm-color",
            cols,
            rows,
            cwd: backendWorkingDirectory(),
            env: process.env as Record<string, string>,
          });
        } else if (connectionType === "local") {
          if (profile.type !== "local") {
            return { ok: false, error: "Profile is not a local shell profile." };
          }
          const shell = resolveLocalShell(profile.shellPath);
          const args = buildLocalPtyArgs(shell);
          ptyProcess = pty.spawn(shell, args, {
            name: "xterm-256color",
            cols,
            rows,
            cwd: resolveLocalWorkingDirectory(profile.workingDirectory),
            env: buildLocalShellEnv(),
          });
        } else {
          // SSH
          if (profile.type !== "ssh") {
            return { ok: false, error: "Profile is not an SSH profile." };
          }
          const knownHosts = await createVerifiedKnownHosts(profile);
          cleanupSshHostFiles = () => rm(knownHosts.directory, { recursive: true, force: true });
          const sshArgsList = sshArgs({
            host: profile.host,
            port: profile.port,
            username: profile.username,
            authMethod: profile.authMethod,
            keyPath: profile.keyPath,
            initialDirectory: profile.initialDirectory,
          }, knownHosts.path);

          ptyProcess = pty.spawn("ssh", sshArgsList, {
            name: "xterm-color",
            cols,
            rows,
            cwd: backendWorkingDirectory(),
            env: process.env as Record<string, string>,
          });
        }
      } catch (err) {
        await cleanupSshHostFiles();
        return {
          ok: false,
          error: `Failed to start terminal: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      const session: TerminalSession = {
        id: sessionId,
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
        scrollbackChunks: [],
        scrollbackBytes: 0,
      };
      sessions.set(sessionId, live);

      // Stream PTY output → frontend via plugin-message event bus
      ptyProcess.onData((data: string) => {
        appendScrollback(live, data);
        const payload: TermDataPayload = {
          sessionId,
          data: btoa(unescape(encodeURIComponent(data))),
        };
        ctx.events.emit(TOPIC_TERM_DATA, payload);
      });

      ptyProcess.onExit(({ exitCode }: { exitCode: number; signal?: number }) => {
        void cleanupSshHostFiles();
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
      live.pty.resize(cols, rows);
      live.meta.cols = cols;
      live.meta.rows = rows;
      return { ok: true };
    })
  );

  /* -- term-close-session ------------------------------------------ */
  unregFns.push(
    ctx.handle("term-close-session", (input: unknown) => {
      const { sessionId } = input as CloseSessionInput;
      const live = sessions.get(sessionId);
      if (!live) return { ok: false, error: "Session not found." };
      try {
        live.pty.kill();
      } catch {
        // ignore
      }
      live.meta.status = "closed";
      live.meta.closedAt = new Date().toISOString();
      sessions.delete(sessionId);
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
      return { ok: true, session: live.meta, scrollbackBase64 };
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
    for (const [, live] of sessions) {
      try {
        live.pty.kill();
      } catch {
        // ignore
      }
    }
    sessions.clear();
    for (const fn of unregFns) fn();
  };

  ctx.signal.addEventListener("abort", deactivate, { once: true });
  return deactivate;
}
