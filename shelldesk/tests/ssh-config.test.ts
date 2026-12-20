/**
 * ssh_config aliases, ProxyJump, ProxyCommand and HostKeyAlias against real sshd
 * processes on loopback, running as the current user.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { checkHostKey, clearHostKeyCache } from "../src/backend/host-keys.ts";
import { registerConnectionManagerHandlers } from "../src/backend/connection-manager.ts";
import { registerTerminalManagerHandlers } from "../src/backend/terminal-manager.ts";
import { setSshConfigFileForTests, sshConfigOrEmpty, sshOverrideArgs } from "../src/backend/ssh-config.ts";
import { buildSshTransportArgs, createVerifiedKnownHosts, executeTargetCommand, sshKeepAliveArgs } from "../src/backend/target-exec.ts";
import { HOST_KEY_CHANGED } from "../src/core/connection-logic.ts";
import type { SshProfile, TestSshResult } from "../src/types/connection.ts";

const SSHD = ["/usr/sbin/sshd", "/usr/bin/sshd"].find((path) => existsSync(path));
const skip = process.platform === "win32" || !SSHD;
const username = skip ? "nobody" : userInfo().username;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

class Sshd {
  private child?: ChildProcess;
  readonly root: string;
  readonly name: string;
  port = 0;
  constructor(root: string, name: string) {
    this.root = root;
    this.name = name;
  }

  private path(file: string): string {
    return join(this.root, `${this.name}-${file}`);
  }

  /** (Re)start with new host keys of the given types, on the same port. */
  async start(types = ["ed25519", "rsa", "ecdsa"]): Promise<void> {
    await this.stop();
    this.port ||= await freePort();
    for (const type of types) {
      await rm(this.path(type), { force: true });
      execFileSync("ssh-keygen", ["-q", "-t", type, "-N", "", "-f", this.path(type)]);
    }
    const config = [
      `Port ${this.port}`,
      "ListenAddress 127.0.0.1",
      ...types.map((type) => `HostKey ${this.path(type)}`),
      `AuthorizedKeysFile ${join(this.root, "authorized_keys")}`,
      "StrictModes no",
      "UsePAM no",
      "PasswordAuthentication no",
      "LogLevel DEBUG1",
      `PidFile ${this.path("pid")}`,
    ];
    await writeFile(this.path("config"), `${config.join("\n")}\n`);
    // OpenSSH 9.8+ would block the tests' many connections from one address.
    try {
      execFileSync(SSHD!, ["-t", "-f", this.path("config"), "-o", "PerSourcePenalties=no"], { stdio: "ignore" });
      await writeFile(this.path("config"), `${[...config, "PerSourcePenalties no"].join("\n")}\n`);
    } catch {
      // Older sshd: no penalties to switch off.
    }
    this.child = spawn(SSHD!, ["-D", "-f", this.path("config"), "-E", this.path("log")], { stdio: "ignore" });
    for (let attempt = 0; attempt < 100; attempt++) {
      const open = await new Promise<boolean>((resolve) => {
        const socket = createConnection(this.port, "127.0.0.1");
        socket.once("connect", () => { socket.destroy(); resolve(true); });
        socket.once("error", () => resolve(false));
      });
      if (open) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`sshd ${this.name} did not start: ${await this.log()}`);
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  }

  log(): Promise<string> {
    return readFile(this.path("log"), "utf8").catch(() => "");
  }

  async clearLog(): Promise<void> {
    await writeFile(this.path("log"), "");
  }

  /** Authentication methods clients have asked for since the log was cleared. */
  async authMethods(): Promise<string[]> {
    return [...new Set([...(await this.log()).matchAll(/userauth-request .* method (\S+)/g)].map((match) => match[1]!))];
  }

  async publicKey(type = "ed25519"): Promise<string> {
    return (await readFile(this.path(`${type}.pub`), "utf8")).split(" ").slice(0, 2).join(" ");
  }

  fingerprint(type = "ed25519"): string {
    return execFileSync("ssh-keygen", ["-l", "-E", "sha256", "-f", this.path(`${type}.pub`)], { encoding: "utf8" }).split(" ")[1]!;
  }
}

describe("ssh_config destinations", { skip }, () => {
  let root: string;
  let jump: Sshd;
  let middle: Sshd;
  let dest: Sshd;
  let knownHosts: string;
  let knownHostsText: string;
  let marker: string;
  let identity: string;
  let originalTmp: string | undefined;
  let tmp: string;
  const handlers = new Map<string, (input: unknown) => unknown>();
  const call = <T>(name: string, input: unknown) => handlers.get(name)!(input) as Promise<T>;

  // Everything but the first one is only reachable, or only named, through ssh_config.
  const direct = ["alias", "keyalias", "keyalias-none", "remote-command", "noisy"];
  const proxied = ["behind", "behind-keyalias", "two-hops", "via-command"];

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "shelldesk-sshd-"));
    // Short on purpose: macOS temp roots under /var/folders leave no room for a unix socket path.
    tmp = await mkdtemp("/tmp/shdt-");
    identity = join(root, "id");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", identity]);
    await writeFile(join(root, "authorized_keys"), await readFile(`${identity}.pub`));
    jump = new Sshd(root, "jump");
    middle = new Sshd(root, "middle");
    dest = new Sshd(root, "dest");
    await Promise.all([jump.start(), middle.start()]);
    await dest.start();

    // The user's known_hosts holds the jump hosts only.
    knownHosts = join(root, "known_hosts");
    knownHostsText = `[127.0.0.1]:${jump.port} ${await jump.publicKey()}\n[127.0.0.1]:${middle.port} ${await middle.publicKey()}\n`;
    marker = join(root, "local-command-ran");
    const config = join(root, "ssh_config");
    const target = `  HostName 127.0.0.1\n  Port ${dest.port}\n`;
    await writeFile(config, [
      `Host jmp\n  HostName 127.0.0.1\n  Port ${jump.port}\n`,
      `Host mid\n  HostName 127.0.0.1\n  Port ${middle.port}\n`,
      `Host alias\n${target}`,
      `Host keyalias\n${target}  HostKeyAlias Pinned-Name\n`,
      `Host keyalias-none\n${target}  HostKeyAlias none\n`,
      // The forwarding fails on a taken port, which ends a session that does not clear it.
      `Host remote-command\n${target}  RemoteCommand echo from-config\n  LocalForward 127.0.0.1:${dest.port} 127.0.0.1:1\n  ExitOnForwardFailure yes\n`,
      // A terminal keeps configured forwardings, so its alias has none to collide.
      `Host terminal-command\n${target}  RemoteCommand echo from-config\n`,
      `Host noisy\n${target}  ForwardAgent yes\n  RemoteForward 0 127.0.0.1:1\n  PermitLocalCommand yes\n  LocalCommand touch ${marker}\n`,
      // Each one detaches ssh, or asks for something other than a shell or a command.
      `Host forks\n${target}  ForkAfterAuthentication yes\n`,
      `Host forks-command\n${target}  ForkAfterAuthentication yes\n  RemoteCommand exit 9\n`,
      `Host no-session\n${target}  SessionType none\n`,
      `Host subsystem\n${target}  SessionType subsystem\n  RemoteCommand sftp\n`,
      // Both would trust a key that is not the pinned one.
      `Host lax-local\n${target}  NoHostAuthenticationForLocalhost yes\n`,
      `Host lax-command\n${target}  KnownHostsCommand /bin/cat ${join(root, "command_known_hosts")}\n`,
      `Host behind\n${target}  ProxyJump jmp\n  ForwardAgent yes\n  RemoteForward 0 127.0.0.1:1\n  PermitLocalCommand yes\n  LocalCommand touch ${marker}\n`,
      `Host behind-keyalias\n${target}  ProxyJump jmp\n  HostKeyAlias Pinned-Name\n`,
      `Host two-hops\n${target}  ProxyJump jmp,mid\n`,
      `Host via-command\n  ProxyCommand ssh -F ${config} -W 127.0.0.1:${dest.port} jmp\n`,
      `Host *\n  IdentityFile ${identity}\n  IdentitiesOnly yes\n  IdentityAgent none\n  UserKnownHostsFile ${knownHosts}\n  GlobalKnownHostsFile /dev/null\n`,
    ].join(""));
    await chmod(config, 0o600);
    setSshConfigFileForTests(config);
    originalTmp = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
    registerConnectionManagerHandlers({
      dataDirectory: join(root, "data"),
      handle(name: string, handler: (input: unknown) => unknown) {
        handlers.set(name, handler);
        return () => handlers.delete(name);
      },
    } as unknown as PluginBackendContext);
  });

  beforeEach(async () => {
    clearHostKeyCache();
    await writeFile(knownHosts, knownHostsText);
    await rm(marker, { force: true });
    await Promise.all([jump.clearLog(), middle.clearLog(), dest.clearLog()]);
  });

  after(async () => {
    setSshConfigFileForTests(undefined);
    if (originalTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmp;
    await call("cm-disconnect", { workspaceId: "ws" });
    await Promise.all([jump.stop(), middle.stop(), dest.stop()]);
    await rm(root, { recursive: true, force: true });
    await rm(tmp, { recursive: true, force: true });
  });

  const target = (host: string, port = 22) => ({ host, port, username });
  const profile = (host: string, fingerprint?: string, type?: string): SshProfile => ({
    ...target(host), type: "ssh", id: host, displayName: host, authMethod: "key", keyPath: identity,
    knownHostFingerprint: fingerprint, knownHostKeyType: type, createdAt: "2026-01-01", updatedAt: "2026-01-01",
  });

  async function assertNothingLeftBehind(): Promise<void> {
    assert.equal(await readFile(knownHosts, "utf8"), knownHostsText, "the user's known_hosts changed");
    assert.deepEqual(await readdir(tmp), []);
  }

  test("every kind of destination is verified, pinned and used", { timeout: 75_000 }, async () => {
    for (const host of [...direct, ...proxied]) {
      clearHostKeyCache();
      const result = await call<TestSshResult>("cm-test-ssh", { ...target(host), authMethod: "key", keyPath: identity });
      assert.deepEqual(result, { ok: true, hostKeyFingerprint: dest.fingerprint(), hostKeyType: "ssh-ed25519", hostKeyChanged: false }, host);
      await call("cm-connect-temporary", { workspaceId: "ws", profile: profile(host, dest.fingerprint(), "ssh-ed25519") });
      const run = await executeTargetCommand(join(root, "data"), "echo $SSH_CONNECTION", { workspaceId: "ws" });
      assert.equal(run.ok, true, `${host}: ${run.error} ${run.stderr}`);
      assert.match(run.stdout, new RegExp(`127\\.0\\.0\\.1 ${dest.port}\\s*$`), host);
      await assertNothingLeftBehind();
    }
    assert.match(await jump.log(), /Accepted publickey/);
    assert.match(await middle.log(), /Accepted publickey/);
  });

  test("a terminal session reaches the destination through two jumps", async () => {
    const pinned = profile("two-hops", dest.fingerprint(), "ssh-ed25519");
    const verified = await createVerifiedKnownHosts(pinned);
    const keepAlive = await sshKeepAliveArgs(pinned);
    const output = execFileSync(
      "ssh",
      [...buildSshTransportArgs(pinned, verified.path, { interactive: true, keepAlive }), "echo on-$((40+2))"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 },
    );
    await rm(verified.directory, { recursive: true });
    assert.match(output, /on-42/);
    await assertNothingLeftBehind();
  });

  test("the key is stored under the name ssh looks up", async () => {
    const entry = async (host: string, port?: number) => {
      const verified = await createVerifiedKnownHosts({ ...profile(host, dest.fingerprint(), "ssh-ed25519"), ...(port && { port }) });
      const text = await readFile(verified.path, "utf8");
      await rm(verified.directory, { recursive: true });
      return text.split(" ")[0];
    };
    assert.equal(await entry("alias"), `[127.0.0.1]:${dest.port}`);
    assert.equal(await entry("keyalias"), "pinned-name");
    // OpenSSH takes this literally and looks up a host called "none".
    assert.equal(await entry("keyalias-none"), "none");
    assert.equal(await entry("behind"), `[127.0.0.1]:${dest.port}`);
    assert.equal(await entry("behind-keyalias"), "pinned-name");
    assert.equal(await entry("via-command"), "via-command");
    // A port other than 22 in the profile beats the one in ssh_config.
    assert.equal(await entry("127.0.0.1", dest.port), `[127.0.0.1]:${dest.port}`);
  });

  test("ssh_config cannot make a session accept a key other than the pinned one", async () => {
    await writeFile(join(root, "command_known_hosts"), `[127.0.0.1]:${dest.port} ${await dest.publicKey()}\n`);
    for (const host of ["lax-local", "lax-command"]) {
      await call("cm-connect-temporary", { workspaceId: "ws", profile: profile(host, dest.fingerprint(), "ssh-ed25519") });
      await executeTargetCommand(join(root, "data"), "true", { workspaceId: "ws" });
      // As if the server now had another key than the cached, verified one.
      const path = join(root, "other_known_hosts");
      await writeFile(path, `[127.0.0.1]:${dest.port} ${await jump.publicKey()}\n`);
      const config = await sshConfigOrEmpty(target(host));
      const result = spawnSync("ssh", [...buildSshTransportArgs(profile(host), path, { interactive: false, config }), "true"], { encoding: "utf8", timeout: 15_000 });
      assert.match(result.stderr, /Host key verification failed/, host);
      assert.equal(result.status, 255, host);
    }
  });

  test("the connection test forwards nothing and runs nothing locally", async () => {
    const result = await call<TestSshResult>("cm-test-ssh", { ...target("noisy"), authMethod: "key", keyPath: identity });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(existsSync(marker), false);
    assert.doesNotMatch(await dest.log(), /server_input_global_request: rtype tcpip|auth-agent-req/);
    await assertNothingLeftBehind();
  });

  test("an initial directory wins over a configured RemoteCommand in the terminal", async (t) => {
    const spawned: string[][] = [];
    const globals = globalThis as { require?: unknown };
    const originalRequire = globals.require;
    globals.require = () => ({
      spawn(_file: string, args: string[]) {
        spawned.push(args);
        return { onData() {}, onExit() {}, kill() {}, write() {}, resize() {} };
      },
    });
    const abort = new AbortController();
    t.after(() => { abort.abort(); globals.require = originalRequire; });
    registerTerminalManagerHandlers({
      dataDirectory: join(root, "data"),
      signal: abort.signal,
      events: { emit() {} },
      handle(name: string, handler: (input: unknown) => unknown) {
        handlers.set(name, handler);
        return () => handlers.delete(name);
      },
    } as unknown as PluginBackendContext);
    const pinned = { ...profile("terminal-command", dest.fingerprint(), "ssh-ed25519"), initialDirectory: "/" };
    await call("cm-connect-temporary", { workspaceId: "ws", profile: pinned });
    const created = await call<{ ok: boolean }>("term-create-session", { workspaceId: "ws", connectionType: "ssh", profileId: pinned.id });
    assert.equal(created.ok, true, JSON.stringify(created));
    // The real arguments, with a command that ends instead of a login shell.
    const result = spawnSync("ssh", [...spawned[0]!.slice(0, -1), "echo in-$PWD"], { encoding: "utf8", timeout: 15_000 });
    assert.match(result.stdout, /in-\//, result.stderr);
  });

  test("batch commands run through the terminal's connection while it is open", { timeout: 30_000 }, async (t) => {
    const children: ChildProcess[] = [];
    const globals = globalThis as { require?: unknown };
    const originalRequire = globals.require;
    // A real ssh without a pty: "-tt" still gives the remote shell a terminal.
    globals.require = () => ({
      spawn(file: string, args: string[]) {
        const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
        children.push(child);
        return {
          onData(listener: (data: string) => void) { child.stdout!.on("data", (chunk) => listener(String(chunk))); },
          onExit(listener: (event: { exitCode: number }) => void) { child.on("exit", (code) => listener({ exitCode: code ?? 1 })); },
          kill() { child.kill(); },
          write(data: string) { child.stdin!.write(data); },
          resize() {},
        };
      },
    });
    const abort = new AbortController();
    t.after(() => { abort.abort(); globals.require = originalRequire; });
    registerTerminalManagerHandlers({
      dataDirectory: join(root, "data"),
      signal: abort.signal,
      events: { emit() {} },
      handle(name: string, handler: (input: unknown) => unknown) {
        handlers.set(name, handler);
        return () => handlers.delete(name);
      },
    } as unknown as PluginBackendContext);
    // The profile has no key: the terminal logs in with whatever ssh_config offers.
    const pinned: SshProfile = { ...profile("alias", dest.fingerprint(), "ssh-ed25519"), id: "mux", authMethod: "password", keyPath: undefined };
    await call("cm-connect-temporary", { workspaceId: "ws", profile: pinned });
    const created = await call<{ ok: boolean }>("term-create-session", { workspaceId: "ws", connectionType: "ssh", profileId: "mux" });
    assert.equal(created.ok, true, JSON.stringify(created));
    const directory = (await readdir(tmp)).find((name) => name.startsWith("shd-"));
    assert.ok(directory, "no control socket directory");
    for (let attempt = 0; attempt < 100 && !existsSync(join(tmp, directory, "s")); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(existsSync(join(tmp, directory, "s")), "the terminal did not become a master");
    await dest.clearLog();

    const shared = await Promise.all([1, 2].map(() => executeTargetCommand(join(root, "data"), "echo $SSH_CONNECTION", { workspaceId: "ws" })));
    for (const run of shared) assert.equal(run.ok, true, `${run.error} ${run.stderr}`);
    // The terminal's TCP connection, and no login of their own.
    assert.equal(shared[0]!.stdout, shared[1]!.stdout);
    assert.doesNotMatch(await dest.log(), /Connection from|Accepted/);

    await call("term-close-connection", { profileId: "mux", workspaceId: "ws" });
    await Promise.all(children.map((child) => child.exitCode ?? new Promise((resolve) => child.once("exit", resolve))));
    // The master is gone: the command connects on its own, still pinned.
    const alone = await executeTargetCommand(join(root, "data"), "echo $SSH_CONNECTION", { workspaceId: "ws" });
    assert.equal(alone.ok, true, `${alone.error} ${alone.stderr}`);
    assert.notEqual(alone.stdout, shared[0]!.stdout);
    await assertNothingLeftBehind();
  });

  test("ssh_config cannot detach a session or replace its shell or command",{ timeout: 40_000 }, async () => {
    for (const host of ["forks", "forks-command", "no-session", "subsystem"]) {
      const result = await call<TestSshResult>("cm-test-ssh", { ...target(host), authMethod: "key", keyPath: identity });
      assert.equal(result.ok, true, `${host} ${JSON.stringify(result)}`);

      const pinned = profile(host, dest.fingerprint(), "ssh-ed25519");
      await call("cm-connect-temporary", { workspaceId: "ws", profile: pinned });
      const run = await executeTargetCommand(join(root, "data"), "echo ran; exit 3", { workspaceId: "ws", timeoutMs: 5_000 });
      assert.equal(run.exitCode, 3, `${host}: ${run.error} ${run.stderr}`);
      assert.match(run.stdout, /ran/, host);

      // A terminal without an initial directory: a login shell fed through its pty.
      const verified = await createVerifiedKnownHosts(pinned);
      const config = await sshConfigOrEmpty(pinned);
      const terminal = spawnSync("ssh", buildSshTransportArgs(pinned, verified.path, { interactive: true, config }), { encoding: "utf8", input: "echo on-$((40+2))\nexit 7\n", timeout: 5_000 });
      await rm(verified.directory, { recursive: true });
      // A configured RemoteCommand is what the terminal runs, and ssh waits for it.
      assert.equal(terminal.status, host === "forks-command" ? 9 : 7, `${host}: ${terminal.stderr}`);
      if (host !== "forks-command") assert.match(terminal.stdout, /on-42/, host);
      await assertNothingLeftBehind();
    }
  });

  test("an assistant command runs no LocalCommand", async () => {
    await call("cm-connect-temporary", { workspaceId: "ws", profile: profile("noisy", dest.fingerprint(), "ssh-ed25519") });
    const run = await executeTargetCommand(join(root, "data"), "true", { workspaceId: "ws" });
    assert.equal(run.ok, true, `${run.error} ${run.stderr}`);
    assert.equal(existsSync(marker), false);
  });

  test("learning a key offers no credential and runs, forwards and writes nothing", { timeout: 30_000 }, async () => {
    for (const host of proxied) {
      for (const pin of [{}, { fingerprint: dest.fingerprint("rsa") }, { fingerprint: "SHA256:old", type: "ssh-ed25519" }]) {
        await dest.clearLog();
        await checkHostKey(target(host), pin);
        assert.deepEqual(await dest.authMethods(), ["none"], `${host} ${JSON.stringify(pin)}`);
        assert.doesNotMatch(await dest.log(), /Accepted|Failed publickey|session_new|server_input_channel_open|server_input_global_request: rtype tcpip/);
      }
    }
    assert.equal(existsSync(marker), false);
    await assertNothingLeftBehind();
  });

  test("a pin of a less preferred type, with or without the stored type, is found through the jump", async () => {
    for (const type of [undefined, "ssh-rsa"]) {
      const check = await checkHostKey(target("behind"), { fingerprint: dest.fingerprint("rsa"), type });
      assert.equal(check.status, "trusted", JSON.stringify(check));
    }
  });

  test("a jump host that is not in known_hosts is not accepted, and is not a changed destination key", async () => {
    // Unknown, then a different key than the one on record.
    for (const text of ["", `[127.0.0.1]:${jump.port} ${await middle.publicKey()}\n`]) {
      await writeFile(knownHosts, text);
      const result = await call<TestSshResult>("cm-test-ssh", { ...target("behind"), authMethod: "key", knownFingerprint: dest.fingerprint(), knownKeyType: "ssh-ed25519" });
      assert.equal(result.ok, false);
      assert.notEqual(result.hostKeyChanged, true);
      assert.equal(result.hostKeyFingerprint, undefined);
      assert.match(result.error!, /through ProxyJump\/ProxyCommand.*Host key verification failed/s);
      assert.equal(await readFile(knownHosts, "utf8"), text);
      assert.deepEqual(await dest.authMethods(), []);
    }
  });

  // The tests below replace the destination's keys.

  test("a changed key behind a jump is blocked, with or without a cached key", async () => {
    const pinned = profile("behind", dest.fingerprint(), "ssh-ed25519");
    await call("cm-connect-temporary", { workspaceId: "ws", profile: pinned });
    await dest.start();
    await dest.clearLog();

    // The cached key is stale: ssh itself refuses, and the next attempt checks again.
    const stale = await executeTargetCommand(join(root, "data"), "true", { workspaceId: "ws" });
    assert.match(stale.stderr, /Host key verification failed/);
    assert.equal((await executeTargetCommand(join(root, "data"), "true", { workspaceId: "ws" })).error, HOST_KEY_CHANGED);

    for (const host of proxied) {
      for (const knownKeyType of ["ssh-ed25519", undefined]) {
        const result = await call<TestSshResult>("cm-test-ssh", { ...target(host), authMethod: "key", keyPath: identity, knownFingerprint: pinned.knownHostFingerprint, knownKeyType });
        assert.equal(result.hostKeyChanged, true, `${host} ${JSON.stringify(result)}`);
        assert.equal(result.hostKeyFingerprint, dest.fingerprint());
      }
    }
    await assert.rejects(createVerifiedKnownHosts(pinned), { message: HOST_KEY_CHANGED });
    assert.deepEqual(await dest.authMethods(), ["none"]);
    await assertNothingLeftBehind();
  });

  test("a stored key type the server no longer has is incomplete, not changed", async () => {
    const pin = { fingerprint: dest.fingerprint(), type: "ssh-ed25519" };
    await dest.start(["rsa"]);
    for (const host of ["alias", "behind"]) {
      const check = await checkHostKey(target(host), pin);
      assert.equal(check.status === "failed" && check.incomplete, true, `${host} ${JSON.stringify(check)}`);
    }
  });

  test("an unreachable destination behind a jump reports what ssh said", async () => {
    await dest.stop();
    await assert.rejects(checkHostKey(target("behind"), {}).then((check) => {
      if (check.status === "failed") throw new Error(check.error);
    }), /through ProxyJump\/ProxyCommand.*(refused|failed)/is);
    await assertNothingLeftBehind();
  });
});

test("a client that does not report an option, or reports its default, gets no override", () => {
  for (const config of [new Map<string, string>(), new Map([["forkafterauthentication", "no"], ["sessiontype", "default"]])]) {
    assert.deepEqual(sshOverrideArgs(config, { remoteCommand: true }), []);
  }
});

/** A server that accepts the "none" method keeps `ssh -N` connected. */
test("a probe that stays connected is ended once it has the key", { skip: process.platform === "win32", timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-linger-"));
  const path = process.env.PATH;
  process.env.PATH = `${root}${delimiter}${path}`;
  t.after(async () => { process.env.PATH = path; await rm(root, { recursive: true, force: true }); });
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(root, "key")]);
  const key = (await readFile(join(root, "key.pub"), "utf8")).split(" ").slice(0, 2).join(" ");
  await writeFile(join(root, "ssh"), `#!/bin/sh
case " $* " in *" -G "*) printf 'proxyjump jmp\\nforkafterauthentication yes\\nknownhostscommand /bin/true\\n'; exit 0;; esac
printf '%s\\n' "$@" > "${join(root, "args")}"
for arg in "$@"; do case "$arg" in UserKnownHostsFile=*) file="\${arg#*=\\"}"; echo "host ${key}" > "\${file%\\"}";; esac; done
sleep 60
`, { mode: 0o755 });
  const started = Date.now();
  const check = await checkHostKey({ host: "host", port: 22, username: "me" }, {});
  assert.equal(check.status, "trusted", JSON.stringify(check));
  assert.ok(Date.now() - started < 10_000);
  const args = (await readFile(join(root, "args"), "utf8")).split("\n");
  assert.ok(args.includes("ForkAfterAuthentication=no") && args.includes("KnownHostsCommand=none"), args.join(" "));
});
