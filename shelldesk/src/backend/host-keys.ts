/**
 * SSH host keys: scanning, fingerprinting and the temporary known_hosts file
 * that every ssh invocation verifies against.
 *
 * A direct destination is read with ssh-keyscan. ssh-keyscan cannot follow
 * ProxyJump or ProxyCommand, so behind a proxy ssh itself learns the key.
 */

import { execFile, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { release as osRelease, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sanitizeChildEnv } from "./local-shell.ts";
import { batchSshEnv, resolveSshRoute, sshConfigArgs, sshPortArgs, type SshRoute, type SshTarget } from "./ssh-config.ts";

const execFileAsync = promisify(execFile);

export const HOST_KEY_SCAN_FAILED = 
  "Could not retrieve the SSH host key for verification. Check the host, port and network connection.";

export interface HostKey {
  /** The known_hosts line, under the name ssh looks up. */
  entry: string;
  /** `SHA256:…`, the format stored in connection profiles. */
  fingerprint: string;
  /** `ssh-ed25519`, `ecdsa-sha2-…` or `ssh-rsa`. */
  type: string;
}

// Which key to store on first use. ssh-keyscan's own output order varies between runs.
const KEY_TYPE_PREFERENCE = ["ssh-ed25519", "ecdsa-", "ssh-rsa"];

function preference(key: HostKey): number {
  const rank = KEY_TYPE_PREFERENCE.findIndex((prefix) => key.type.startsWith(prefix));
  return rank < 0 ? KEY_TYPE_PREFERENCE.length : rank;
}

// ssh-keyscan opens one unauthenticated connection per type, and OpenSSH 9.8+
// (PerSourcePenalties) blocks a client after a handful of them. Ask for as little as possible.
const SCAN_TYPES = ["ed25519", "rsa", "ecdsa"];

/** The server's host keys of the given types, most preferred first. */
export async function scanHostKeys(
  host: string,
  port: number,
  types = SCAN_TYPES,
): Promise<{ keys: HostKey[]; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(
    "ssh-keyscan",
    ["-p", String(port), "-t", types.join(), "--", host],
    { env: sanitizeChildEnv(), timeout: 10_000, windowsHide: true },
  );
  return { keys: await fingerprintEntries(keyLines(stdout)), stderr };
}

function keyLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("#"));
}

/** known_hosts lines with their fingerprints, most preferred first. */
async function fingerprintEntries(entries: string[]): Promise<HostKey[]> {
  if (entries.length === 0) return [];
  const directory = await mkdtemp(join(tmpdir(), "shelldesk-keyscan-"));
  try {
    const scanPath = join(directory, "scan.pub");
    const keys: HostKey[] = [];
    // One key per file keeps each fingerprint paired with its entry.
    for (const entry of entries) {
      await writeFile(scanPath, `${entry}\n`, { encoding: "utf8", mode: 0o600 });
      const { stdout: listing } = await execFileAsync(
        "ssh-keygen",
        ["-l", "-f", scanPath, "-E", "sha256"],
        { env: sanitizeChildEnv(), timeout: 5_000, windowsHide: true },
      );
      const fingerprint = listing.trim().split(/\s+/)[1];
      if (fingerprint) keys.push({ entry, fingerprint, type: entry.split(/\s+/)[1] ?? "" });
    }
    return keys.sort((a, b) => preference(a) - preference(b));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Plain host key algorithms of each family, so a certificate is never negotiated.
const ALGORITHMS: Record<string, string> = {
  ed25519: "ssh-ed25519",
  ecdsa: "ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521",
  rsa: "rsa-sha2-512,rsa-sha2-256",
};

/**
 * Arguments for an ssh that only records the destination's host key in the empty file
 * `knownHostsPath`. It offers no credential, opens no session, forwards nothing and
 * runs no LocalCommand. Jump hosts do not inherit any of this: they stay verified and
 * authenticated as the user's own ssh_config says.
 */
function probeArgs(target: SshTarget, route: SshRoute, knownHostsPath: string, algorithms: string): string[] {
  const options = [
    "StrictHostKeyChecking=accept-new",
    `UserKnownHostsFile=${quotedPath(knownHostsPath)}`,
    "GlobalKnownHostsFile=none",
    "HashKnownHosts=no",
    "CheckHostIP=no",
    "UpdateHostKeys=no",
    "VerifyHostKeyDNS=no",
    `HostKeyAlgorithms=${algorithms}`,
    "BatchMode=yes",
    "PreferredAuthentications=none",
    "PubkeyAuthentication=no",
    "PasswordAuthentication=no",
    "KbdInteractiveAuthentication=no",
    "GSSAPIAuthentication=no",
    "HostbasedAuthentication=no",
    "ClearAllForwardings=yes",
    "Tunnel=no",
    "PermitLocalCommand=no",
    "RemoteCommand=none",
    "ControlMaster=no",
    "ControlPath=none",
    "ConnectTimeout=8",
    ...(route.knownHostsCommand ? ["KnownHostsCommand=none"] : []),
    // A forked ssh would escape the probe's timeout.
    ...(route.forkAfterAuthentication ? ["ForkAfterAuthentication=no"] : []),
  ];
  return [
    ...sshConfigArgs(),
    // No remote command (-N), terminal, stdin, agent, X11 or GSSAPI delegation.
    "-N", "-T", "-n", "-a", "-x", "-k",
    ...sshPortArgs(target.port),
    ...options.flatMap((option) => ["-o", option]),
    "--", `${target.username}@${target.host}`,
  ];
}

const PROBE_TIMEOUT_MS = 20_000;
// A server that accepts the "none" method leaves `ssh -N` connected.
const PROBE_LINGER_MS = 2_000;

/** Run a probe to its end, or stop it soon after the key arrived. */
function runProbe(args: string[], knownHostsPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // Its own process group: no controlling terminal to prompt on, and the proxy dies with it.
    const detached = process.platform !== "win32";
    const child = spawn("ssh", args, { env: batchSshEnv(), stdio: ["ignore", "ignore", "pipe"], detached, windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4_000); });
    const stop = () => {
      try {
        if (detached) process.kill(-child.pid!, "SIGTERM");
        else child.kill();
      } catch {
        // Already gone.
      }
      child.stderr.destroy();
    };
    const timeout = setTimeout(() => {
      stderr += "\nTimed out.";
      stop();
    }, PROBE_TIMEOUT_MS);
    let seen = 0;
    const poll = setInterval(() => {
      if (!(statSync(knownHostsPath, { throwIfNoEntry: false })?.size)) return;
      seen ||= Date.now();
      if (Date.now() - seen >= PROBE_LINGER_MS) stop();
    }, 100);
    const done = () => {
      clearTimeout(timeout);
      clearInterval(poll);
    };
    child.on("error", (error) => { done(); reject(error); });
    // A leftover proxy process may keep stderr open after ssh has exited.
    child.on("exit", () => { setTimeout(() => child.stderr.destroy(), 500).unref(); });
    child.on("close", () => { done(); resolve(stderr); });
  });
}

const NO_SUCH_KEY_TYPE = "no matching host key type";

function proxyError(stderr: string): Error {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return new Error(
    `Could not retrieve the SSH host key through ProxyJump/ProxyCommand. Jump hosts must already be in your known_hosts and accept a key without prompting (ssh-agent). ssh said: ${lines.slice(-4).join(" ").slice(-300) || "nothing"}`,
  );
}

/** The key ssh negotiates with these algorithms, or none if the server has no such type. */
async function probeHostKey(target: SshTarget, route: SshRoute, algorithms: string): Promise<{ keys: HostKey[]; stderr: string }> {
  const directory = await mkdtemp(join(tmpdir(), "shelldesk-probe-"));
  try {
    const path = join(directory, "known_hosts");
    const stderr = await runProbe(probeArgs(target, route, path, algorithms), path);
    const keys = await fingerprintEntries(keyLines(await readFile(path, "utf8").catch(() => "")).slice(0, 1));
    if (keys.length === 0 && !stderr.includes(NO_SUCH_KEY_TYPE)) throw proxyError(stderr);
    return { keys, stderr };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * One connection per key. Without a pin, a single one negotiating the preferred type;
 * with a pin, one per type until the fingerprint shows up.
 */
async function probeHostKeys(
  target: SshTarget,
  route: SshRoute,
  types: string[],
  fingerprint: string | undefined,
): Promise<{ keys: HostKey[]; stderr: string }> {
  if (!fingerprint) {
    return probeHostKey(target, route, ["ed25519", "ecdsa", "rsa"].map((type) => ALGORITHMS[type]).join());
  }
  const keys: HostKey[] = [];
  let stderr = "";
  for (const type of types) {
    const result = await probeHostKey(target, route, ALGORITHMS[type]!);
    keys.push(...result.keys);
    stderr = result.stderr;
    if (result.keys.some((key) => key.fingerprint === fingerprint)) break;
  }
  return { keys, stderr };
}

/** ssh-keyscan on the resolved address, with entries renamed to what ssh will look up. */
async function scanDirect(route: SshRoute, types: string[]): Promise<{ keys: HostKey[]; stderr: string }> {
  const { keys, stderr } = await scanHostKeys(route.hostname, route.port, types)
    // ssh-keyscan exits 1 when it gets no key; the reason is only on the error.
    .catch((error: { code?: unknown; stderr?: string }) => {
      if (error.code === "ENOENT") {
        throw new Error("ssh-keyscan or ssh-keygen not found. Install the OpenSSH client and ensure it is in PATH.");
      }
      return { keys: [] as HostKey[], stderr: error.stderr ?? "" };
    });
  return {
    keys: keys.map((key) => ({ ...key, entry: key.entry.replace(/^\S+/, () => route.knownHostsName) })),
    stderr,
  };
}

const SCAN_RETRY_DELAY_MS = 300;

export const HOST_KEY_SCAN_INCOMPLETE =
  "Incomplete SSH host key scan: the stored fingerprint could not be checked. Wait a few minutes before retrying, because servers can block repeated connections. If this persists, verify the server's host key with its administrator, then delete the profile and create it again.";

export type HostKeyCheck =
  /** `key` matches the pin, or is the preferred key on first use. */
  | { status: "trusted"; key: HostKey }
  /** Proven mismatch. `key` is the new key the user may verify and accept. */
  | { status: "changed"; key: HostKey }
  | { status: "failed"; error: string; incomplete?: true };

// The ssh-keyscan type name. A server has at most one key per family in a scan; an ECDSA
// curve change is still an ECDSA change.
function family(type: string): string {
  return type.startsWith("ecdsa-") ? "ecdsa" : type.replace(/^ssh-/, "");
}

function scanError(host: string, port: number, stderr: string): string {
  if (stderr.includes("Connection refused")) return `SSH connection refused on port ${port}.`;
  if (stderr.includes("No route to host") || stderr.includes("Network")) return `Cannot reach host ${host}.`;
  return HOST_KEY_SCAN_FAILED;
}

/**
 * Compare the server's keys with the pinned one.
 *
 * A scan can return only some key types, so a missing match proves
 * nothing by itself. "changed" needs a different key of the pinned type or, for
 * pins saved without a type, all three types with no match.
 *
 * A pinned type is scanned alone first. The second and last scan asks for all
 * types (typed pin) or only the ones still missing, at most five connections.
 */
async function scanAndCompare(
  target: SshTarget,
  route: SshRoute,
  pin: { fingerprint?: string; type?: string },
): Promise<HostKeyCheck> {
  const pinned = pin.fingerprint && pin.type ? family(pin.type) : undefined;
  let types = pinned && SCAN_TYPES.includes(pinned) ? [pinned] : SCAN_TYPES;
  const seen = new Map<string, HostKey>();
  let firstError = HOST_KEY_SCAN_FAILED;
  for (let attempt = 1; attempt <= 2 && types.length > 0; attempt++) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, SCAN_RETRY_DELAY_MS));
    const { keys, stderr } = route.proxied
      ? await probeHostKeys(target, route, types, pin.fingerprint)
      : await scanDirect(route, types);

    const first = keys[0];
    if (attempt === 1 && !first) {
      firstError = scanError(route.hostname, route.port, stderr);
      // An empty single-type scan may only mean the server dropped that type.
      if (types === SCAN_TYPES || firstError !== HOST_KEY_SCAN_FAILED) return { status: "failed", error: firstError };
    }
    if (!pin.fingerprint) return { status: "trusted", key: first! };
    const match = keys.find((key) => key.fingerprint === pin.fingerprint);
    if (match) return { status: "trusted", key: match };

    if (pinned) {
      const different = keys.find((key) => family(key.type) === pinned);
      if (different) return { status: "changed", key: different };
    }
    for (const key of keys) seen.set(family(key.type), key);
    types = pinned ? SCAN_TYPES : SCAN_TYPES.filter((type) => !seen.has(type));
  }

  if (seen.size === 0) return { status: "failed", error: firstError };
  if (!pinned && seen.size === SCAN_TYPES.length) {
    const [preferred] = [...seen.values()].sort((a, b) => preference(a) - preference(b));
    return { status: "changed", key: preferred! };
  }
  return { status: "failed", error: HOST_KEY_SCAN_INCOMPLETE, incomplete: true };
}

// Bursts of assistant commands must not rescan. ssh still verifies against the cached
// line, so a server that changed its key in the meantime is refused, never trusted.
const CACHE_MS = 60_000;
const verified = new Map<string, { key: HostKey; expires: number }>();
const pending = new Map<string, Promise<HostKeyCheck>>();

function cacheId({ host, port, username }: SshTarget, fingerprint: string): string {
  // The user name too: `Match user` can route the same host differently.
  return JSON.stringify([host, port, username, fingerprint]);
}

export function forgetHostKey(target: SshTarget, fingerprint: string): void {
  verified.delete(cacheId(target, fingerprint));
}

export function clearHostKeyCache(): void {
  verified.clear();
  pending.clear();
}

/** Always scans, and records the outcome for `verifiedHostKey`. */
export async function checkHostKey(
  target: SshTarget,
  pin: { fingerprint?: string; type?: string },
): Promise<HostKeyCheck> {
  const check = await scanAndCompare(target, await resolveSshRoute(target), pin);
  if (check.status === "trusted") {
    verified.set(cacheId(target, check.key.fingerprint), { key: check.key, expires: Date.now() + CACHE_MS });
  } else if (pin.fingerprint) {
    forgetHostKey(target, pin.fingerprint);
  }
  return check;
}

/** `checkHostKey` for opening a session: reuses a recent or running check of the same pin. */
export async function verifiedHostKey(
  target: SshTarget,
  pin: { fingerprint: string; type?: string },
): Promise<HostKeyCheck> {
  const id = cacheId(target, pin.fingerprint);
  const cached = verified.get(id);
  if (cached && cached.expires > Date.now()) return { status: "trusted", key: cached.key };
  let running = pending.get(id);
  if (!running) {
    running = checkHostKey(target, pin).finally(() => pending.delete(id));
    pending.set(id, running);
  }
  return running;
}

/** A known_hosts file holding only `key`. The caller removes `directory`. */
export async function writeKnownHosts(key: HostKey): Promise<{ path: string; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), "shelldesk-ssh-"));
  const path = join(directory, "known_hosts");
  try {
    await writeFile(path, `${key.entry}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return { path, directory };
}

/** ssh splits a path option at spaces unless it is quoted, and reads "\\" as an escape. */
function quotedPath(path: string, platform: NodeJS.Platform = process.platform): string {
  return `"${platform === "win32" ? path.replaceAll("\\", "/") : path}"`;
}

/** ssh options that accept only the keys in `knownHostsPath` and never touch the user's known_hosts. */
export function hostVerificationArgs(
  knownHostsPath: string,
  platform: NodeJS.Platform = process.platform,
  release = osRelease(),
): string[] {
  // ssh rejects unknown options, and KnownHostsCommand needs OpenSSH 8.5. macOS 12
  // (Darwin 21) ships newer; Windows and Linux installs may ship older.
  const hasKnownHostsCommand = platform === "darwin" && Number.parseInt(release, 10) >= 21;
  return [
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${quotedPath(knownHostsPath, platform)}`,
    "-o", "GlobalKnownHostsFile=none",
    // ssh_config must not add other ways to trust a key. Connection sharing is set by
    // the caller (`controlArgs`), so ssh_config cannot reuse an unverified connection.
    "-o", "VerifyHostKeyDNS=no",
    "-o", "NoHostAuthenticationForLocalhost=no",
    ...(hasKnownHostsCommand ? ["-o", "KnownHostsCommand=none"] : []),
  ];
}
