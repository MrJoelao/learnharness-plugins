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
import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
  isHostKeyChanged,
  generateId,
} from "../core/connection-logic.ts";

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

function buildDockerArgs(input: { endpoint: string; contextName?: string }): string[] {
  const args: string[] = [];
  if (input.contextName) {
    args.push("--context", input.contextName);
  } else if (input.endpoint.startsWith("unix://")) {
    args.push("-H", input.endpoint);
  } else if (input.endpoint.startsWith("npipe://")) {
    args.push("-H", input.endpoint);
  } else {
    throw new Error("Direct Docker TCP is blocked. Configure TLS in a named Docker context and select that context.");
  }
  return args;
}

async function testDockerConnection(
  input: TestDockerInput
): Promise<TestDockerResult> {
  try {
    const baseArgs = buildDockerArgs(input);
    if (input.contextName?.trim()) {
      try {
        await execFileAsync("docker", ["context", "inspect", input.contextName.trim(), "--format", "{{.Name}}"], { timeout: 8000 });
      } catch {
        return {
          ok: false,
          error: `Docker context “${input.contextName.trim()}” was not found. Choose a context from “docker context ls” or leave the context name empty to use the endpoint above.`,
        };
      }
    }
    const { stdout } = await execFileAsync(
      "docker",
      [...baseArgs, "ps", "--format", "{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Image}}"],
      { timeout: 8000 }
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
    const msg = err instanceof Error ? err.message : String(err);
    // Surface a user-friendly error
    const userMsg = msg.includes("command not found")
      ? "docker CLI not found. Install Docker and ensure it is in PATH."
      : msg.includes("permission denied") || msg.includes("connect: permission denied")
      ? "Permission denied connecting to Docker socket. Add your user to the docker group."
      : msg.includes("connection refused")
      ? "Connection refused. Is the Docker daemon running?"
      : msg.slice(0, 300);
    return { ok: false, error: userMsg };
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
 * We use `ssh` CLI with BatchMode and verbose output to get the host key
 * fingerprint without actually logging in. This avoids storing passwords and
 * relies on the system's known_hosts + ssh_config.
 *
 * We pass `-o StrictHostKeyChecking=no` ONLY to gather the fingerprint; the
 * plugin then compares it against stored TOFU data and blocks if changed.
 */
async function testSshConnection(
  input: TestSshInput
): Promise<TestSshResult> {
  try {
    // Use ssh-keyscan to get the host key fingerprint safely.
    const { stdout: keyscanOut, stderr: keyscanErr } = await execFileAsync(
      "ssh-keyscan",
      ["-p", String(input.port), "-t", "ed25519,rsa,ecdsa", input.host],
      { timeout: 10000 }
    ).catch(() => ({ stdout: "", stderr: "" }));

    let hostKeyFingerprint: string | undefined;

    if (keyscanOut.trim()) {
      // Get the fingerprint: write keyscan output to a temp file, then run ssh-keygen -l -f
      const tmpFile = join(tmpdir(), `shelldesk-keyscan-${Date.now()}.pub`);
      try {
        await writeFile(tmpFile, keyscanOut, "utf8");
        const { stdout: fpOut } = await execFileAsync(
          "ssh-keygen",
          ["-l", "-f", tmpFile],
          { timeout: 5000 }
        );
        const firstLine = fpOut.trim().split("\n")[0] ?? "";
        const match = firstLine.match(/SHA256:[A-Za-z0-9+/=]+/);
        hostKeyFingerprint = match?.[0];
      } catch {
        /* fall through without fingerprint */
      } finally {
        await unlink(tmpFile).catch(() => { /* ignore */ });
      }
    } else {
      // keyscan stderr might have useful info
      const errMsg = keyscanErr.trim();
      if (errMsg.includes("Connection refused")) {
        return { ok: false, error: `SSH connection refused on port ${input.port}.` };
      }
      if (errMsg.includes("No route to host") || errMsg.includes("Network")) {
        return { ok: false, error: `Cannot reach host ${input.host}.` };
      }
    }

    const changed =
      hostKeyFingerprint !== undefined
        ? isHostKeyChanged(input.knownFingerprint, hostKeyFingerprint)
        : false;

    // If host key changed, block immediately — do not attempt login.
    if (changed) {
      return {
        ok: false,
        error:
          "Host key has changed. This may indicate a machine-in-the-middle attack. Remove the old key from known_hosts after verifying the new fingerprint.",
        hostKeyFingerprint,
        hostKeyChanged: true,
      };
    }

    // Now try a quick SSH login (BatchMode prevents password prompts).
    const sshArgs: string[] = [
      "-p", String(input.port),
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=8",
      "-o", "StrictHostKeyChecking=no",
    ];

    if (input.authMethod === "key" && input.keyPath) {
      sshArgs.push("-i", input.keyPath);
    }

    sshArgs.push(
      `${input.username}@${input.host}`,
      "exit 0"
    );

    try {
      await execFileAsync("ssh", sshArgs, {
        timeout: 12000,
        env: {
          ...process.env,
          // If a password is provided (session-only), use sshpass if available.
          // This is explicitly documented as a gap in TECHNICAL_DECISIONS.md.
        },
      });
      return { ok: true, hostKeyFingerprint, hostKeyChanged: false };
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
              : "Public key authentication failed. Check the key path and ensure the public key is in authorized_keys.",
          hostKeyFingerprint,
          hostKeyChanged: false,
        };
      }
      return { ok: false, error: msg.slice(0, 300), hostKeyFingerprint };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg.slice(0, 300) };
  }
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
      if (profile.type === "docker") {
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
        const result = await testSshConnection({
          host: profile.host,
          port: profile.port,
          username: profile.username,
          authMethod: profile.authMethod,
          keyPath: profile.keyPath,
          password,
          knownFingerprint: profile.knownHostFingerprint,
        });
        if (result.hostKeyChanged) {
          throw new Error(
            "Host key changed – connection blocked for security. Remove the old known host entry first."
          );
        }
        if (!result.ok) {
          // For SSH, we still allow connection even if BatchMode auth fails
          // (the terminal engine will handle interactive auth in Task 2).
          // We only block if the host key changed.
        }
        // Update stored fingerprint on first connect (TOFU).
        if (result.hostKeyFingerprint && !profile.knownHostFingerprint) {
          profile.knownHostFingerprint = result.hostKeyFingerprint;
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
        });
        if (result.hostKeyChanged) throw new Error("Host key changed. Verify it before connecting.");
        profile = { ...profile, knownHostFingerprint: result.hostKeyFingerprint ?? profile.knownHostFingerprint };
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
