import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { clearHostKeyCache, hostVerificationArgs } from "../src/backend/host-keys.ts";
import { registerConnectionManagerHandlers } from "../src/backend/connection-manager.ts";
import { buildSshTransportArgs, createVerifiedKnownHosts, executeTargetCommand } from "../src/backend/target-exec.ts";
import { HOST_KEY_CHANGED } from "../src/core/connection-logic.ts";
import type { SshProfile, TestSshResult } from "../src/types/connection.ts";

const skip = process.platform === "win32";
const ED = "host ssh-ed25519 ED";
const EC = "host ecdsa-sha2-nistp256 EC";
const RSA = "host ssh-rsa RSA";
const ORDERS = [[ED, EC, RSA], [RSA, ED, EC], [EC, RSA, ED]];
const SCAN_FAILED = "Could not retrieve the SSH host key for verification. Check the host, port and network connection.";

/** Fake OpenSSH binaries: the scan output is a file, a key's fingerprint is its third field. */
async function setup(t: TestContext, options: { realKeygen?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-hostkey-"));
  const bin = join(root, "bin");
  const tmp = join(root, "tmp");
  await mkdir(bin);
  await mkdir(tmp);
  const fakes: Record<string, string> = {
    "ssh-keyscan": `if [ -f "$FAKE_DIR/scan-stderr" ]; then cat "$FAKE_DIR/scan-stderr" >&2; exit 1; fi
n=1; [ -f "$FAKE_DIR/scan-count" ] && read -r n < "$FAKE_DIR/scan-count" && n=$((n+1))
echo "$n" > "$FAKE_DIR/scan-count"
types=; while [ $# -gt 0 ]; do [ "$1" = -t ] && types=$2; shift; done
echo "$types" >> "$FAKE_DIR/scan-types"
file="$FAKE_DIR/scan"; [ -f "$file.$n" ] && file="$file.$n"
awk -v t=",$types," '/^#/ { print; next } { f=$2; sub(/^ssh-/, "", f); sub(/^ecdsa-.*/, "ecdsa", f); if (index(t, "," f ",")) print }' "$file"`,
    // "-G" only asks for the configuration: an empty answer means a direct connection.
    ssh: `case " $* " in *" -G "*) exit 0;; esac
printf '%s\\n' "$@" > "$FAKE_DIR/ssh-args"
for arg in "$@"; do case "$arg" in UserKnownHostsFile=*) file="\${arg#*=\\"}"; cat "\${file%\\"}" > "$FAKE_DIR/ssh-known-hosts";; esac; done
if [ -f "$FAKE_DIR/ssh-stderr" ]; then cat "$FAKE_DIR/ssh-stderr" >&2; exit 255; fi`,
  };
  if (!options.realKeygen) {
    fakes["ssh-keygen"] = `while [ "$1" != "-f" ]; do shift; done
awk '!/^#/ && NF { print "256 SHA256:" $3 " " $1 " (X)" }' "$2"`;
  }
  for (const [name, body] of Object.entries(fakes)) {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }

  const overrides = { FAKE_DIR: root, TMPDIR: tmp, PATH: `${bin}${delimiter}${process.env.PATH}` };
  const original = Object.keys(overrides).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, overrides);
  t.after(async () => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  clearHostKeyCache();
  const handlers = new Map<string, (input: unknown) => unknown>();
  registerConnectionManagerHandlers({
    dataDirectory: join(root, "data"),
    handle(name: string, handler: (input: unknown) => unknown) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as PluginBackendContext);

  return {
    tmp,
    dataDirectory: join(root, "data"),
    /** Key types requested per ssh-keyscan run since the last call; each type is one connection. */
    scanTypes: async () => {
      const log = join(root, "scan-types");
      const runs = await readFile(log, "utf8").then((text) => text.trimEnd().split("\n"), () => []);
      await rm(log, { force: true });
      return runs;
    },
    sshSucceeds: () => rm(join(root, "ssh-stderr"), { force: true }),
    call: <T>(name: string, input: unknown) => handlers.get(name)!(input) as Promise<T>,
    scan: (lines: string[]) => writeFile(join(root, "scan"), `# host:22 SSH-2.0-OpenSSH\n${lines.join("\n")}\n`),
    /** One scan output per attempt, then the last one repeats. */
    scanSequence: async (attempts: string[][]) => {
      for (const name of await readdir(root)) {
        if (name.startsWith("scan.") || name === "scan-count") await rm(join(root, name));
      }
      for (const [index, lines] of attempts.entries()) await writeFile(join(root, `scan.${index + 1}`), `${lines.join("\n")}\n`);
      await writeFile(join(root, "scan"), `${attempts.at(-1)!.join("\n")}\n`);
    },
    scans: async () => Number(await readFile(join(root, "scan-count"), "utf8")),
    scanFails: (stderr: string) => writeFile(join(root, "scan-stderr"), stderr),
    scanSucceeds: () => rm(join(root, "scan-stderr"), { force: true }),
    sshFails: (stderr: string) => writeFile(join(root, "ssh-stderr"), stderr),
    sshArgs: async () => (await readFile(join(root, "ssh-args"), "utf8")).trimEnd().split("\n"),
    sshKnownHosts: () => readFile(join(root, "ssh-known-hosts"), "utf8"),
    sshRan: () => access(join(root, "ssh-args")).then(() => true, () => false),
  };
}

const input = { host: "host", port: 22, username: "me", authMethod: "key" as const };

function sshProfile(knownHostFingerprint?: string): SshProfile {
  const now = "2026-01-01T00:00:00.000Z";
  return { ...input, type: "ssh", id: "s", displayName: "SSH", keyPath: "~/key", knownHostFingerprint, createdAt: now, updatedAt: now };
}

test("a stored fingerprint of any scanned key type matches in every scan order", { skip }, async (t) => {
  const fake = await setup(t);
  for (const order of ORDERS) {
    await fake.scan(order);
    for (const [entry, fingerprint] of [[ED, "SHA256:ED"], [EC, "SHA256:EC"], [RSA, "SHA256:RSA"]] as const) {
      const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, knownFingerprint: fingerprint });
      assert.deepEqual(result, { ok: true, hostKeyFingerprint: fingerprint, hostKeyType: entry.split(" ")[1], hostKeyChanged: false });
      assert.equal(await fake.sshKnownHosts(), `${entry}\n`);

      const verified = await createVerifiedKnownHosts(sshProfile(fingerprint));
      assert.equal(await readFile(verified.path, "utf8"), `${entry}\n`);
      await rm(verified.directory, { recursive: true });
    }
  }
});

test("first use picks ed25519, then ecdsa, then rsa regardless of scan order", { skip }, async (t) => {
  const fake = await setup(t);
  const cases: Array<[string[], string]> = [
    ...ORDERS.map((order): [string[], string] => [order, "SHA256:ED"]),
    [[RSA, EC], "SHA256:EC"],
    [[RSA], "SHA256:RSA"],
  ];
  for (const [lines, expected] of cases) {
    await fake.scan(lines);
    const result = await fake.call<TestSshResult>("cm-test-ssh", input);
    assert.equal(result.hostKeyFingerprint, expected, lines.join(", "));
    const { connection } = await fake.call<{ connection: { profile: SshProfile } }>(
      "cm-connect-temporary", { workspaceId: "w", profile: sshProfile() },
    );
    assert.equal(connection.profile.knownHostFingerprint, expected);
  }
});

test("a changed host key is blocked before any login", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scan([RSA, ED, EC]);
  const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, knownFingerprint: "SHA256:OLD" });
  assert.equal(result.ok, false);
  assert.equal(result.hostKeyChanged, true);
  assert.equal(result.hostKeyFingerprint, "SHA256:ED");
  await assert.rejects(fake.call("cm-connect-temporary", { workspaceId: "w", profile: sshProfile("SHA256:OLD") }), { message: HOST_KEY_CHANGED });
  await assert.rejects(createVerifiedKnownHosts(sshProfile("SHA256:OLD")), /host key has changed/);
  assert.equal(await fake.sshRan(), false);
  assert.deepEqual(await readdir(fake.tmp), []);
});

test("the test login verifies against a temporary known_hosts and removes it", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scan([RSA, ED]);
  await fake.call("cm-test-ssh", { ...input, keyPath: "~/.ssh/id_test" });
  const args = await fake.sshArgs();
  const options = args.filter((_, index) => args[index - 1] === "-o");
  const knownHosts = options.find((option) => option.startsWith("UserKnownHostsFile="))!.slice('UserKnownHostsFile="'.length, -1);
  for (const option of ["StrictHostKeyChecking=yes", "GlobalKnownHostsFile=none", "BatchMode=yes", "ConnectTimeout=8", "VerifyHostKeyDNS=no", "ControlPath=none"]) {
    assert.ok(options.includes(option), `missing ${option} in ${args.join(" ")}`);
  }
  assert.equal(dirname(dirname(knownHosts)), fake.tmp);
  assert.equal(await fake.sshKnownHosts(), `${ED}\n`);
  assert.equal(args[args.indexOf("-i") + 1], join(homedir(), ".ssh/id_test"));
  assert.deepEqual(args.slice(-3), ["--", "me@host", "exit 0"]);
  assert.deepEqual(await readdir(fake.tmp), []);

  await fake.call("cm-test-ssh", { ...input, authMethod: "password", keyPath: "~/.ssh/id_test" });
  assert.equal((await fake.sshArgs()).includes("-i"), false);
});

test("login failures keep their messages and the temporary files are removed", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scan([ED]);
  await fake.sshFails("me@host: Permission denied (publickey,password).\n");
  const password = await fake.call<TestSshResult>("cm-test-ssh", { ...input, authMethod: "password" });
  assert.match(password.error!, /OpenSSH will ask for the password/);
  assert.equal(password.hostKeyFingerprint, "SHA256:ED");
  const key = await fake.call<TestSshResult>("cm-test-ssh", input);
  assert.match(key.error!, /Public key authentication failed.*passphrase.*ssh-add/);
  await fake.sshFails("kex_exchange_identification: Connection closed by remote host\n");
  const other = await fake.call<TestSshResult>("cm-test-ssh", input);
  assert.equal(other.error, "kex_exchange_identification: Connection closed by remote host");
  assert.deepEqual(await readdir(fake.tmp), []);
});

test("no login is attempted when the host key cannot be scanned", { skip }, async (t) => {
  const fake = await setup(t);
  // No scan file: the fake ssh-keyscan fails. Then an empty scan that succeeds.
  for (const prepare of [async () => {}, () => fake.scan([])]) {
    await prepare();
    for (const knownFingerprint of [undefined, "SHA256:ED"]) {
      const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, knownFingerprint });
      assert.deepEqual(result, { ok: false, error: SCAN_FAILED });
    }
  }
  assert.equal(await fake.sshRan(), false);
});

test("a failing ssh-keyscan reports what its stderr says", { skip }, async (t) => {
  const fake = await setup(t);
  const cases: Array<[string, string]> = [
    ["connect to host host port 22: Connection refused\n", "SSH connection refused on port 22."],
    ["connect to host host port 22: No route to host\n", "Cannot reach host host."],
    ["getaddrinfo host: Name or service not known\n", SCAN_FAILED],
  ];
  for (const [stderr, error] of cases) {
    await fake.scanFails(stderr);
    assert.deepEqual(await fake.call<TestSshResult>("cm-test-ssh", input), { ok: false, error });
  }
  assert.equal(await fake.sshRan(), false);
});

test("fingerprints from the real ssh-keygen match each stored key type", { skip }, async (t) => {
  const fake = await setup(t, { realKeygen: true });
  const keys = join(fake.tmp, "..", "keys");
  await mkdir(keys);
  const scanned = await Promise.all(["rsa", "ecdsa", "ed25519"].map(async (type) => {
    const path = join(keys, type);
    execFileSync("ssh-keygen", ["-q", "-t", type, "-N", "", "-f", path]);
    const [algorithm, blob] = (await readFile(`${path}.pub`, "utf8")).split(" ");
    // The format older profiles were saved with: default hash, first SHA256 token.
    const fingerprint = execFileSync("ssh-keygen", ["-l", "-f", `${path}.pub`]).toString().match(/SHA256:[A-Za-z0-9+/=]+/)![0];
    return { line: `[host]:2222 ${algorithm} ${blob}`, fingerprint };
  }));
  await fake.scan(scanned.map((key) => key.line));
  for (const key of scanned) {
    const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, port: 2222, knownFingerprint: key.fingerprint });
    assert.deepEqual(result, { ok: true, hostKeyFingerprint: key.fingerprint, hostKeyType: key.line.split(" ")[1], hostKeyChanged: false });
    assert.equal(await fake.sshKnownHosts(), `${key.line}\n`);
  }
  const first = await fake.call<TestSshResult>("cm-test-ssh", { ...input, port: 2222 });
  assert.equal(first.hostKeyFingerprint, scanned[2]!.fingerprint);
});

const OLD_ED = { knownFingerprint: "SHA256:ED", knownKeyType: "ssh-ed25519" };

function typedProfile(): SshProfile {
  return { ...sshProfile("SHA256:ED"), knownHostKeyType: "ssh-ed25519" };
}

test("a partial scan without the stored key type is retried and then accepted", { skip }, async (t) => {
  const fake = await setup(t);
  for (const knownKeyType of ["ssh-ed25519", undefined]) {
    await fake.scanSequence([[RSA], [RSA, ED]]);
    const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, knownFingerprint: "SHA256:ED", knownKeyType });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(await fake.scans(), 2);
  }
});

test("a stored key type that never comes back is an incomplete scan, never a changed key", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scanSequence([[RSA, EC]]);
  const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, ...OLD_ED });
  assert.equal(result.ok, false);
  assert.equal(result.hostKeyIncomplete, true);
  assert.notEqual(result.hostKeyChanged, true);
  assert.equal(result.hostKeyFingerprint, undefined);
  assert.match(result.error!, /Incomplete SSH host key scan.*delete the profile and create it again/);
  assert.doesNotMatch(result.error!, /in a moment|immediately/);
  assert.deepEqual(await fake.scanTypes(), ["ed25519", "ed25519,rsa,ecdsa"]);
  await assert.rejects(fake.call("cm-connect-temporary", { workspaceId: "w", profile: typedProfile() }), /Incomplete SSH host key scan/);
  await fake.call("cm-save-profile", { profile: typedProfile() });
  await assert.rejects(fake.call("cm-set-active", { workspaceId: "w", profileId: "s" }), /Incomplete SSH host key scan/);
  await assert.rejects(createVerifiedKnownHosts(typedProfile()), /Incomplete SSH host key scan/);
  assert.equal(await fake.sshRan(), false);
});

test("a different key of the stored type is a changed key", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scanSequence([["host ssh-ed25519 NEW"]]);
  const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, ...OLD_ED });
  assert.equal(result.hostKeyChanged, true);
  assert.equal(result.hostKeyFingerprint, "SHA256:NEW");
  assert.equal(result.hostKeyType, "ssh-ed25519");
  assert.equal(await fake.scans(), 1);
  await assert.rejects(createVerifiedKnownHosts(typedProfile()), { message: HOST_KEY_CHANGED });
  assert.equal(await fake.sshRan(), false);
});

test("without a stored type, changed needs all three key types and no match", { skip }, async (t) => {
  const fake = await setup(t);
  const untyped = { ...input, knownFingerprint: "SHA256:OLD" };

  for (const attempts of [[[ED, EC, RSA]], [[RSA], [ED, EC]]]) {
    await fake.scanSequence(attempts);
    assert.equal((await fake.call<TestSshResult>("cm-test-ssh", untyped)).hostKeyChanged, true, JSON.stringify(attempts));
  }
  await fake.scanTypes();

  for (const attempts of [[[RSA]], [[RSA, EC]], [[RSA], [EC], [RSA]], [[RSA], [], [RSA]]]) {
    await fake.scanSequence(attempts);
    const result = await fake.call<TestSshResult>("cm-test-ssh", untyped);
    assert.equal(result.hostKeyIncomplete, true, JSON.stringify(attempts));
    assert.notEqual(result.hostKeyChanged, true);
    assert.equal(result.hostKeyFingerprint, undefined);
    // The second run asks only for what is still missing.
    const runs = await fake.scanTypes();
    assert.equal(runs.length, 2);
    assert.ok(runs.join().split(",").length <= 5, runs.join(" | "));
  }
  assert.equal(await fake.sshRan(), false);
});

test("a typed pin costs one connection, and a refused port is not scanned again", { skip }, async (t) => {
  const fake = await setup(t);
  for (const [lines, status] of [[[ED, EC, RSA], "ok"], [["host ssh-ed25519 NEW"], "changed"]] as const) {
    await fake.scan([...lines]);
    const result = await fake.call<TestSshResult>("cm-test-ssh", { ...input, ...OLD_ED });
    assert.equal(result.ok, status === "ok");
    assert.deepEqual(await fake.scanTypes(), ["ed25519"]);
  }
  await fake.scanFails("connect to host host port 22: Connection refused\n");
  await assert.rejects(createVerifiedKnownHosts(typedProfile()), { message: "SSH connection refused on port 22." });
});

test("a verified key is reused for a short time, but the connection test always scans", { skip }, async (t) => {
  const fake = await setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  await fake.scan([ED]);
  const connect = async () => {
    const verified = await createVerifiedKnownHosts(typedProfile());
    assert.equal(await readFile(verified.path, "utf8"), `${ED}\n`);
    await rm(verified.directory, { recursive: true });
  };

  await Promise.all([connect(), connect(), connect()]);
  await connect();
  assert.deepEqual(await fake.scanTypes(), ["ed25519"]);

  // Another port or pin is another entry.
  await assert.rejects(createVerifiedKnownHosts({ ...typedProfile(), knownHostFingerprint: "SHA256:OTHER" }), { message: HOST_KEY_CHANGED });
  await fake.scanTypes();
  await (await createVerifiedKnownHosts({ ...typedProfile(), port: 2200 }).then((v) => rm(v.directory, { recursive: true })));
  assert.deepEqual(await fake.scanTypes(), ["ed25519"]);

  t.mock.timers.setTime(61_000);
  await connect();
  assert.deepEqual(await fake.scanTypes(), ["ed25519"]);

  await fake.scan(["host ssh-ed25519 NEW"]);
  assert.equal((await fake.call<TestSshResult>("cm-test-ssh", { ...input, ...OLD_ED })).hostKeyChanged, true);
  await assert.rejects(createVerifiedKnownHosts(typedProfile()), { message: HOST_KEY_CHANGED });
});

test("an ssh host key verification failure drops the cached key", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scan([ED]);
  await fake.call("cm-connect-temporary", { workspaceId: "w", profile: typedProfile() });
  await fake.sshFails("Host key verification failed.\n");
  assert.equal((await executeTargetCommand(fake.dataDirectory, "true", { workspaceId: "w" })).ok, false);
  await fake.sshSucceeds();
  await fake.scan(["host ssh-ed25519 NEW"]);
  assert.equal((await executeTargetCommand(fake.dataDirectory, "true", { workspaceId: "w" })).error, HOST_KEY_CHANGED);
  await fake.call("cm-disconnect", { workspaceId: "w" });
});

test("the key type is stored on first use and added to verified profiles that lack it", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scan([RSA, EC]);
  for (const profile of [sshProfile(), sshProfile("SHA256:EC")]) {
    await fake.call("cm-save-profile", { profile });
    await fake.call("cm-set-active", { workspaceId: "w", profileId: "s" });
    const [saved] = await fake.call<SshProfile[]>("cm-list-profiles", {});
    assert.equal(saved!.knownHostFingerprint, "SHA256:EC");
    assert.equal(saved!.knownHostKeyType, "ecdsa-sha2-nistp256");
  }
});

test("a session reports a failed scan like the connection test does", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scanFails("connect to host host port 22: Connection refused\n");
  await assert.rejects(createVerifiedKnownHosts(typedProfile()), { message: "SSH connection refused on port 22." });
});

test("only non-interactive ssh is batch mode, so a terminal can ask for a passphrase", () => {
  for (const authMethod of ["key", "password"] as const) {
    const profile = { ...sshProfile(), authMethod };
    assert.ok(buildSshTransportArgs(profile, "/k", { interactive: false }).includes("BatchMode=yes"));
    assert.equal(buildSshTransportArgs(profile, "/k", { interactive: true }).includes("BatchMode=yes"), false);
  }
});

test("KnownHostsCommand is disabled only where every client understands it", () => {
  const disables = (platform: NodeJS.Platform, release: string) =>
    hostVerificationArgs("/k", platform, release).includes("KnownHostsCommand=none");
  assert.equal(disables("darwin", "21.6.0"), true);
  assert.equal(disables("darwin", "25.0.0"), true);
  assert.equal(disables("darwin", "20.6.0"), false);
  assert.equal(disables("linux", "6.8.0"), false);
  assert.equal(disables("win32", "10.0.22631"), false);
});

test("a failed key scan keeps the user out of the workspace, a failed login does not", { skip }, async (t) => {
  const fake = await setup(t);
  const profile: SshProfile = { ...typedProfile(), authMethod: "password" };
  // The active connection is module state that earlier tests leave behind.
  await fake.call("cm-disconnect", { workspaceId: "w" });
  await fake.call("cm-save-profile", { profile });
  const connects = [
    () => fake.call("cm-set-active", { workspaceId: "w", profileId: "s" }),
    () => fake.call("cm-connect-temporary", { workspaceId: "w", profile }),
  ];

  await fake.scanFails("connect to host host port 22: Connection refused\n");
  for (const connect of connects) await assert.rejects(connect(), { message: "SSH connection refused on port 22." });
  assert.equal(await fake.call("cm-get-active", {}), null);

  const path = process.env.PATH;
  process.env.PATH = fake.tmp;
  for (const connect of connects) await assert.rejects(connect(), /ssh-keyscan.*not found.*PATH/);
  process.env.PATH = path;
  assert.equal(await fake.call("cm-get-active", {}), null);
  assert.equal(await fake.sshRan(), false);

  await fake.scanSucceeds();
  await fake.scan([ED]);
  for (const stderr of ["me@host: Permission denied (publickey,password).\n", "Enter passphrase: authentication failed\n"]) {
    await fake.sshFails(stderr);
    for (const connect of connects) await connect();
  }
  await fake.call("cm-disconnect", { workspaceId: "w" });
});

test("an ssh transport failure (exit 255) is an execution error, not a command result", { skip }, async (t) => {
  const fake = await setup(t);
  await fake.scan([ED]);
  await fake.call("cm-connect-temporary", { workspaceId: "w", profile: { ...typedProfile(), authMethod: "password" } });
  await fake.sshFails("me@host: Permission denied (publickey,password).\n");
  const password = await executeTargetCommand(fake.dataDirectory, "true", { workspaceId: "w" });
  assert.equal(password.exitCode, -1);
  assert.match(password.error!, /open the terminal/i);
  assert.match(password.stderr, /Permission denied/);

  await fake.call("cm-connect-temporary", { workspaceId: "w", profile: typedProfile() });
  await fake.sshFails("ssh: connect to host host port 22: Connection refused\n");
  const key = await executeTargetCommand(fake.dataDirectory, "true", { workspaceId: "w" });
  assert.equal(key.exitCode, -1);
  assert.match(key.error!, /Connection refused/);
  await fake.call("cm-disconnect", { workspaceId: "w" });
});
