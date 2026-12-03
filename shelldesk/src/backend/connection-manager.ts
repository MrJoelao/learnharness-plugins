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
import { readFile, writeFile, mkdir, rm, unlink } from "node:fs/promises";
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

async function readActive(
  dataDir: string
): Promise<ActiveConnection | null> {
  try {
    const raw = await readFile(join(dataDir, ACTIVE_FILE), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as ActiveConnection;
  } catch {
    return null;
  }
}

async function writeActive(
  dataDir: string,
  conn: ActiveConnection | null
): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  if (conn === null) {
    try {
      await unlink(join(dataDir, ACTIVE_FILE));
    } catch {
      /* ignore if not found */
    }
  } else {
    await writeFile(
      join(dataDir, ACTIVE_FILE),
      JSON.stringify(conn, null, 2),
      "utf8"
    );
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

let _activeConnection: ActiveConnection | null = null;
const _activeListeners = new Set<(conn: ActiveConnection | null) => void>();

function setActiveConnection(conn: ActiveConnection | null): void {
  _activeConnection = conn;
  for (const listener of _activeListeners) {
    try {
      listener(conn);
    } catch {
      /* isolate listener errors */
    }
  }
}

export function getActiveConnection(): ActiveConnection | null {
  return _activeConnection;
}

export function onActiveConnectionChange(
  listener: (conn: ActiveConnection | null) => void
): () => void {
  _activeListeners.add(listener);
  return () => _activeListeners.delete(listener);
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
  void readActive(dataDirectory).then((conn) => {
    if (conn) setActiveConnection(conn);
  });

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
      if (_activeConnection?.profile.id === id) {
        setActiveConnection(null);
        await writeActive(dataDirectory, null);
      }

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
    ctx.handle("cm-get-active", async () => {
      return _activeConnection;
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

      setActiveConnection(conn);
      await writeActive(dataDirectory, conn);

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
      setActiveConnection(connection);
      return { ok: true, connection };
    })
  );

  /* -- cm-disconnect ------------------------------------------------ */
  unregFns.push(
    ctx.handle("cm-disconnect", async () => {
      setActiveConnection(null);
      await writeActive(dataDirectory, null);
      return { ok: true };
    })
  );

  return () => {
    for (const fn of unregFns) fn();
  };
}
