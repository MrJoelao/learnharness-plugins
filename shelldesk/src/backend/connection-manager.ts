/**
 * Connection Manager – Node.js backend handlers.
 *
 * Transport decisions (see TECHNICAL_DECISIONS.md):
 *  - Docker: child_process docker CLI  (no extra npm dep, context-aware)
 *  - SSH test:  child_process ssh CLI  (no extra npm dep, honours system ssh_config)
 *
 * Secrets policy:
 *  - Passwords are NEVER written to disk.
 *  - SSH private-key paths are stored (the key file itself is not copied).
 *  - knownHostFingerprint is stored to enable host-key-change detection.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rm, unlink, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import type {
  ConnectionProfile,
  ActiveConnection,
  TestDockerInput,
  TestDockerResult,
  ContainerInfo,
  TestSshInput,
  TestSshResult,
  SaveProfileInput,
  DeleteProfileInput,
  SetActiveInput,
  ConnectTemporaryInput,
  ListDockerContainersInput,
} from "../types/connection.ts";
import {
  deserialiseProfile,
  validateDockerProfile,
  validateLocalProfile,
  validateSshProfile,
  stripSecrets,
  generateId,
  buildDockerEndpointArgs,
  dockerErrorMessage,
  sshOptionLikeError,
  HOST_KEY_CHANGED,
} from "../core/connection-logic.ts";
import { checkHostKey, hostVerificationArgs, writeKnownHosts } from "./host-keys.ts";
import { isSafeId } from "../core/safe-id.ts";
import { sanitizeChildEnv } from "./local-shell.ts";
import { batchSshEnv, sshConfigArgs, sshConfigOrEmpty, sshOverrideArgs, sshPortArgs } from "./ssh-config.ts";

const execFileAsync = promisify(execFile);

const PROFILES_FILE = "cm-profiles.json";
const ACTIVE_FILE = "cm-active.json";

/* ------------------------------------------------------------------ */
/* File helpers                                                          */
/* ------------------------------------------------------------------ */

async function readProfiles(dataDir: string): Promise<ConnectionProfile[]> {
  try {
    const raw = await readFile(join(dataDir, PROFILES_FILE), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const p = deserialiseProfile(item);
      return p ? [p] : [];
    });
  } catch {
    return [];
  }
}

async function writeProfiles(
  dataDir: string,
  profiles: ConnectionProfile[]
): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    join(dataDir, PROFILES_FILE),
    JSON.stringify(profiles, null, 2),
    "utf8"
  );
}

interface ActiveFile {
  workspaces: Record<string, ActiveConnection>;
}

function parseActiveConnection(raw: unknown): ActiveConnection | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const profile = deserialiseProfile(r["profile"]);
  if (!profile || r["type"] !== profile.type) return null;
  const meta: Record<string, string> = {};
  if (typeof r["meta"] === "object" && r["meta"] !== null) {
    for (const [key, value] of Object.entries(r["meta"])) if (typeof value === "string") meta[key] = value;
  }
  return {
    type: profile.type,
    profile,
    connectedAt: typeof r["connectedAt"] === "string" ? r["connectedAt"] : "",
    meta,
  };
}

/** Accepts `{ version: 2, workspaces }`; any other shape (the legacy single-connection file) is dropped. */
export function parseActiveFile(raw: unknown): ActiveFile {
  const file: ActiveFile = { workspaces: {} };
  if (typeof raw !== "object" || raw === null) return file;
  const r = raw as Record<string, unknown>;
  if (r["version"] !== 2) return file;
  if (typeof r["workspaces"] === "object" && r["workspaces"] !== null) {
    for (const [workspaceId, entry] of Object.entries(r["workspaces"])) {
      const active = parseActiveConnection(entry);
      if (active) file.workspaces[workspaceId] = active;
    }
  }
  return file;
}

async function readActive(dataDir: string): Promise<ActiveFile> {
  try {
    return parseActiveFile(JSON.parse(await readFile(join(dataDir, ACTIVE_FILE), "utf8")));
  } catch {
    return { workspaces: {} };
  }
}

let writeChain: Promise<void> = Promise.resolve();

/** Writes the persisted connections; writes are serialised so the last in-memory state wins. */
function writeActive(dataDir: string): Promise<void> {
  const next = writeChain.then(() => writeActiveNow(dataDir));
  writeChain = next.catch(() => undefined);
  return next;
}

async function writeActiveNow(dataDir: string): Promise<void> {
  const file: ActiveFile = { workspaces: {} };
  for (const [workspaceId, conn] of _persistedConnections) file.workspaces[workspaceId] = conn;
  await mkdir(dataDir, { recursive: true });
  if (Object.keys(file.workspaces).length === 0) {
    try {
      await unlink(join(dataDir, ACTIVE_FILE));
    } catch {
      /* ignore if not found */
    }
    return;
  }
  const target = join(dataDir, ACTIVE_FILE);
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify({ version: 2, ...file }, null, 2), "utf8");
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

/** Puts each saved connection back under its own workspace. */
export async function restoreActiveConnections(dataDir: string): Promise<void> {
  const file = await readActive(dataDir);
  for (const [workspaceId, conn] of Object.entries(file.workspaces)) {
    if (!_activeConnections.has(workspaceId)) persistActiveConnection(conn, workspaceId);
  }
}

/* ------------------------------------------------------------------ */
/* Docker helpers                                                        */
/* ------------------------------------------------------------------ */

async function testDockerConnection(
  input: TestDockerInput
): Promise<TestDockerResult> {
  try {
    const baseArgs = buildDockerEndpointArgs(input, process.env);
    const contextName = input.contextName?.trim();
    if (contextName) {
      try {
        await execFileAsync("docker", ["context", "inspect", contextName, "--format", "{{.Name}}"], { env: sanitizeChildEnv(), timeout: 8000, windowsHide: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
        return {
          ok: false,
          error: `Docker context “${contextName}” was not found. Choose a context from “docker context ls” or leave the context name empty to use the endpoint above.`,
        };
      }
    }
    const { stdout } = await execFileAsync(
      "docker",
      [...baseArgs, "ps", "--format", "{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Image}}"],
      { env: sanitizeChildEnv(), timeout: 8000, windowsHide: true }
    );
    const containers: ContainerInfo[] = stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((line) => {
        const [id = "", name = "", status = "", image = ""] = line.split("\t");
        return { id, name, status, image };
      });
    return { ok: true, containers };
  } catch (err: unknown) {
    return { ok: false, error: dockerErrorMessage(err, process.platform) };
  }
}

async function listDockerContainers(
  input: ListDockerContainersInput
): Promise<TestDockerResult> {
  return testDockerConnection(input);
}

/* ------------------------------------------------------------------ */
/* SSH helpers                                                           */
/* ------------------------------------------------------------------ */

/**
 * Check the server's host key against the stored one, then try a BatchMode login that trusts only the matched (or, on first use, the
 * preferred) key. Passwords are never stored.
 */
async function testSshConnection(
  input: TestSshInput
): Promise<TestSshResult> {
  try {
    const optionError = sshOptionLikeError(input);
    if (optionError) return { ok: false, error: optionError.message };

    const check = await checkHostKey(input, {
      fingerprint: input.knownFingerprint,
      type: input.knownKeyType,
    });
    // Without a verified host key there is nothing to log in against.
    if (check.status === "failed") {
      return { ok: false, error: check.error, ...(check.incomplete && { hostKeyIncomplete: true }) };
    }

    const { key } = check;
    const hostKeyFingerprint = key.fingerprint;
    const hostKeyType = key.type;

    // If host key changed, block immediately — do not attempt login.
    if (check.status === "changed") {
      return { ok: false, error: HOST_KEY_CHANGED, hostKeyFingerprint, hostKeyType, hostKeyChanged: true };
    }

    // Now try a quick SSH login (BatchMode prevents password prompts).
    const knownHosts = await writeKnownHosts(key);
    const sshArgs: string[] = [
      ...sshConfigArgs(),
      ...sshPortArgs(input.port),
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=8",
      ...hostVerificationArgs(knownHosts.path),
      ...sshOverrideArgs(await sshConfigOrEmpty(input), { remoteCommand: true }),
      // The test only logs in: no agent or X11 forwarding, tunnels or LocalCommand.
      "-a", "-x",
      "-o", "ClearAllForwardings=yes",
      "-o", "PermitLocalCommand=no",
    ];

    if (input.authMethod === "key" && input.keyPath) {
      sshArgs.push("-i", input.keyPath.replace(/^~(?=$|[\\/])/, homedir()));
    }

    sshArgs.push(
      // Nothing after "--" is read as an option.
      "--",
      `${input.username}@${input.host}`,
      "exit 0"
    );

    try {
      await execFileAsync("ssh", sshArgs, {
        // ConnectTimeout does not cover the hops of a proxy.
        timeout: 20_000,
        env: batchSshEnv(),
        windowsHide: true,
      });
      return { ok: true, hostKeyFingerprint, hostKeyType, hostKeyChanged: false };
    } catch (sshErr: unknown) {
      const msg = sshErr instanceof Error ? sshErr.message : String(sshErr);

      // BatchMode=yes means auth failures come through as specific exit codes.
      if (
        msg.includes("Permission denied") ||
        msg.includes("publickey") ||
        msg.includes("authentication failed")
      ) {
        return {
          ok: false,
          error:
            input.authMethod === "password"
              ? "Host key verified. OpenSSH will ask for the password in the terminal when you connect."
              : "Public key authentication failed. Check the key path and authorized_keys. A key with a passphrase must be loaded in ssh-agent (ssh-add) for this test; the terminal asks for the passphrase.",
          hostKeyFingerprint,
          hostKeyType,
          hostKeyChanged: false,
        };
      }
      // `msg` starts with the whole command line; ssh's own words are more useful.
      const stderr = (sshErr as { stderr?: string }).stderr?.trim();
      return { ok: false, error: (stderr || msg).slice(0, 300), hostKeyFingerprint, hostKeyType };
    } finally {
      await rm(knownHosts.directory, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg.slice(0, 600) };
  }
}

/**
 * A changed or unchecked host key blocks the connection. A failed login does not:
 * the terminal can still ask for a password or passphrase.
 */
function throwIfHostKeyUnverified(result: TestSshResult): void {
  if (result.hostKeyChanged || (!result.ok && !result.hostKeyFingerprint)) throw new Error(result.error);
}

/* ------------------------------------------------------------------ */
/* Active connection state (in-process cache)                           */
/* ------------------------------------------------------------------ */

/** `null` entry = that workspace disconnected; a workspace never inherits another's connection. */
const _activeConnections = new Map<string, ActiveConnection | null>();

/** Subset of the in-memory connections that `cm-set-active` made durable; temporary ones never enter it. */
const _persistedConnections = new Map<string, ActiveConnection>();

export function setActiveConnection(conn: ActiveConnection | null, workspaceId: string): void {
  _activeConnections.set(workspaceId, conn);
  _persistedConnections.delete(workspaceId);
}

function persistActiveConnection(conn: ActiveConnection, workspaceId: string): void {
  setActiveConnection(conn, workspaceId);
  _persistedConnections.set(workspaceId, conn);
}

/**
 * Points a workspace at a temporary connection (lab sandbox) without touching its durable one.
 * The returned function puts the previous connection back, unless the user changed it in the meantime.
 */
export function overrideActiveConnection(conn: ActiveConnection, workspaceId: string): () => void {
  const previous = _activeConnections.get(workspaceId);
  _activeConnections.set(workspaceId, conn);
  return () => {
    if (_activeConnections.get(workspaceId) !== conn) return;
    if (previous === undefined) _activeConnections.delete(workspaceId);
    else _activeConnections.set(workspaceId, previous);
  };
}

export function resetActiveConnectionsForTest(): void {
  _activeConnections.clear();
  _persistedConnections.clear();
}

export function getActiveConnection(workspaceId: string | undefined): ActiveConnection | null {
  return workspaceId === undefined ? null : _activeConnections.get(workspaceId) ?? null;
}

function workspaceIdOf(input: unknown): string | undefined {
  const value = (input as { workspaceId?: unknown } | null | undefined)?.workspaceId;
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (!isSafeId(value)) throw new Error("Workspace non valido.");
  return value;
}

function requireWorkspaceId(input: unknown): string {
  const workspaceId = workspaceIdOf(input);
  if (!workspaceId) throw new Error("Workspace richiesto.");
  return workspaceId;
}

/* ------------------------------------------------------------------ */
/* Handler registration                                                  */
/* ------------------------------------------------------------------ */

export function registerConnectionManagerHandlers(
  ctx: PluginBackendContext
): () => void {
  const { dataDirectory } = ctx;

  const unregFns: Array<() => void> = [];

  // Restore active connection on boot (best-effort).
  // Every write waits for it, so an early write cannot erase saved connections it has not read yet.
  writeChain = writeChain.then(() => restoreActiveConnections(dataDirectory)).catch(() => undefined);

  /* -- cm-list-profiles -------------------------------------------- */
  unregFns.push(
    ctx.handle("cm-list-profiles", async () => {
      const profiles = await readProfiles(dataDirectory);
      return profiles.map(stripSecrets);
    })
  );

  /* -- cm-save-profile ---------------------------------------------- */
  unregFns.push(
    ctx.handle("cm-save-profile", async (input: unknown) => {
      const { profile } = input as SaveProfileInput;
      if (!profile || typeof profile !== "object") {
        throw new Error("Invalid profile data.");
      }
      if (profile.type === "ssh") {
        const errors = validateSshProfile(profile);
        if (errors.length) throw new Error(errors[0]?.message ?? "Invalid SSH profile.");
      } else if (profile.type === "docker") {
        const errors = validateDockerProfile(profile);
        if (errors.length) throw new Error(errors[0]?.message ?? "Invalid Docker profile.");
      } else if (profile.type === "local") {
        const errors = validateLocalProfile(profile);
        if (errors.length) throw new Error(errors[0]?.message ?? "Invalid local shell profile.");
      }

      const profiles = await readProfiles(dataDirectory);
      const now = new Date().toISOString();

      // Ensure id exists
      const profileWithId: ConnectionProfile = {
        ...profile,
        id: profile.id || generateId(),
        updatedAt: now,
        createdAt: profile.createdAt || now,
      } as ConnectionProfile;

      const idx = profiles.findIndex((p) => p.id === profileWithId.id);
      if (idx >= 0) {
        profiles[idx] = profileWithId;
      } else {
        profiles.push(profileWithId);
      }

      await writeProfiles(dataDirectory, profiles);
      return { ok: true, profile: stripSecrets(profileWithId) };
    })
  );

  /* -- cm-delete-profile -------------------------------------------- */
  unregFns.push(
    ctx.handle("cm-delete-profile", async (input: unknown) => {
      const { id } = input as DeleteProfileInput;
      const profiles = await readProfiles(dataDirectory);
      const filtered = profiles.filter((p) => p.id !== id);
      await writeProfiles(dataDirectory, filtered);

      // Clear active if it was the deleted profile
      let cleared = false;
      for (const [workspaceId, active] of _activeConnections) {
        if (active?.profile.id !== id) continue;
        setActiveConnection(null, workspaceId);
        cleared = true;
      }
      if (cleared) await writeActive(dataDirectory);

      return { ok: true };
    })
  );

  /* -- cm-test-docker ----------------------------------------------- */
  unregFns.push(
    ctx.handle("cm-test-docker", async (input: unknown) => {
      return testDockerConnection(input as TestDockerInput);
    })
  );

  /* -- cm-list-docker-containers ------------------------------------ */
  unregFns.push(
    ctx.handle("cm-list-docker-containers", async (input: unknown) => {
      return listDockerContainers(input as ListDockerContainersInput);
    })
  );

  /* -- cm-test-ssh -------------------------------------------------- */
  unregFns.push(
    ctx.handle("cm-test-ssh", async (input: unknown) => {
      return testSshConnection(input as TestSshInput);
    })
  );

  /* -- cm-get-active ------------------------------------------------ */
  unregFns.push(
    ctx.handle("cm-get-active", async (input: unknown) => {
      return getActiveConnection(workspaceIdOf(input));
    })
  );

  /* -- cm-set-active ------------------------------------------------ */
  unregFns.push(
    ctx.handle("cm-set-active", async (input: unknown) => {
      const { profileId, password } = input as SetActiveInput;
      const profiles = await readProfiles(dataDirectory);
      const profile = profiles.find((p) => p.id === profileId);

      if (!profile) {
        throw new Error(`Profile "${profileId}" not found.`);
      }

      // Verify before confirming.
      if (profile.type === "docker") {
        const result = await testDockerConnection({
          endpoint: profile.endpoint,
          contextName: profile.contextName,
        });
        if (!result.ok) {
          throw new Error(`Docker connection failed: ${result.error}`);
        }
      } else if (profile.type === "ssh") {
        const optionError = sshOptionLikeError(profile);
        if (optionError) throw new Error(optionError.message);
        const result = await testSshConnection({
          host: profile.host,
          port: profile.port,
          username: profile.username,
          authMethod: profile.authMethod,
          keyPath: profile.keyPath,
          password,
          knownFingerprint: profile.knownHostFingerprint,
          knownKeyType: profile.knownHostKeyType,
        });
        throwIfHostKeyUnverified(result);
        // Store the fingerprint on first connect (TOFU), and the key type once verified.
        if (result.hostKeyFingerprint && (!profile.knownHostFingerprint || !profile.knownHostKeyType)) {
          profile.knownHostFingerprint = result.hostKeyFingerprint;
          profile.knownHostKeyType = result.hostKeyType;
          const idx = profiles.findIndex((p) => p.id === profile.id);
          if (idx >= 0) profiles[idx] = profile;
          await writeProfiles(dataDirectory, profiles);
        }
      }

      const conn: ActiveConnection = {
        type: profile.type,
        profile,
        connectedAt: new Date().toISOString(),
        meta: {},
      };

      persistActiveConnection(conn, requireWorkspaceId(input));
      await writeActive(dataDirectory);

      return { ok: true, connection: conn };
    })
  );

  /* -- cm-connect-temporary ----------------------------------------- */
  unregFns.push(
    ctx.handle("cm-connect-temporary", async (input: unknown) => {
      if (typeof input !== "object" || input === null) throw new Error("Invalid temporary connection.");
      const { profile: rawProfile, password } = input as ConnectTemporaryInput;
      let profile = deserialiseProfile(rawProfile);
      if (!profile) throw new Error("Invalid connection profile.");
      if (!profile.id.trim()) profile = { ...profile, id: generateId() };
      if (!profile.displayName.trim()) throw new Error("Connection name is required.");

      if (profile.type === "docker") {
        const validationErrors = validateDockerProfile(profile);
        if (validationErrors.length > 0) throw new Error(validationErrors[0]?.message ?? "Invalid Docker profile.");
        const result = await testDockerConnection({ endpoint: profile.endpoint, contextName: profile.contextName });
        if (!result.ok) throw new Error(`Docker connection failed: ${result.error}`);
      } else if (profile.type === "local") {
        const validationErrors = validateLocalProfile(profile);
        if (validationErrors.length > 0) throw new Error(validationErrors[0]?.message ?? "Invalid local shell profile.");
      } else {
        const validationErrors = validateSshProfile(profile);
        if (validationErrors.length > 0) throw new Error(validationErrors[0]?.message ?? "Invalid SSH profile.");
        const result = await testSshConnection({
          host: profile.host,
          port: profile.port,
          username: profile.username,
          authMethod: profile.authMethod,
          keyPath: profile.keyPath,
          password,
          knownFingerprint: profile.knownHostFingerprint,
          knownKeyType: profile.knownHostKeyType,
        });
        throwIfHostKeyUnverified(result);
        if (result.hostKeyFingerprint) {
          profile = { ...profile, knownHostFingerprint: result.hostKeyFingerprint, knownHostKeyType: result.hostKeyType };
        }
      }

      const connection: ActiveConnection = {
        type: profile.type,
        profile,
        connectedAt: new Date().toISOString(),
        meta: {},
      };
      setActiveConnection(connection, requireWorkspaceId(input));
      await writeActive(dataDirectory);
      return { ok: true, connection };
    })
  );

  /* -- cm-disconnect ------------------------------------------------ */
  unregFns.push(
    ctx.handle("cm-disconnect", async (input: unknown) => {
      setActiveConnection(null, requireWorkspaceId(input));
      await writeActive(dataDirectory);
      return { ok: true };
    })
  );

  return () => {
    for (const fn of unregFns) fn();
  };
}
