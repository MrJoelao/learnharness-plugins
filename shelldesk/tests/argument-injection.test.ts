import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerConnectionManagerHandlers } from "../src/backend/connection-manager.ts";
import { createVerifiedKnownHosts, executeTargetCommand } from "../src/backend/target-exec.ts";
import { registerTerminalManagerHandlers } from "../src/backend/terminal-manager.ts";
import type { SshProfile } from "../src/types/connection.ts";

const skip = process.platform === "win32";
const now = "2026-01-01T00:00:00.000Z";
const ssh: SshProfile = {
  type: "ssh", id: "s", displayName: "SSH", host: "host", port: 22, username: "me",
  authMethod: "key", keyPath: "~/key", knownHostFingerprint: "SHA256:x", createdAt: now, updatedAt: now,
};
const docker = { type: "docker", id: "d", displayName: "Docker", endpoint: "unix:///var/run/docker.sock", createdAt: now, updatedAt: now };

/** Every ssh and docker binary on PATH only records that it ran. */
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-args-"));
  const marker = join(root, "ran");
  for (const name of ["ssh", "ssh-keyscan", "ssh-keygen", "docker"]) {
    await writeFile(join(root, name), `#!/bin/sh\necho "$0 $*" >> '${marker}'\n`, { mode: 0o755 });
  }
  const globals = globalThis as { require?: unknown };
  const originalRequire = globals.require;
  const spawned: string[] = [];
  globals.require = () => ({
    spawn(file: string) {
      spawned.push(file);
      return { onData() {}, onExit() {}, kill() {}, write() {}, resize() {} };
    },
  });
  const originalPath = process.env.PATH;
  process.env.PATH = root;

  const handlers = new Map<string, (input: unknown) => unknown>();
  const abort = new AbortController();
  const ctx = {
    dataDirectory: join(root, "data"),
    signal: abort.signal,
    events: { emit() {} },
    handle(name: string, handler: (input: unknown) => unknown) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as PluginBackendContext;
  registerConnectionManagerHandlers(ctx);
  registerTerminalManagerHandlers(ctx);
  t.after(async () => {
    abort.abort();
    process.env.PATH = originalPath;
    globals.require = originalRequire;
    await rm(root, { recursive: true, force: true });
  });
  return {
    ctx,
    root,
    spawned,
    call: async <T = { ok: boolean; error?: string }>(name: string, input: unknown) => await handlers.get(name)!(input) as T,
    ran: () => access(marker).then(() => true, () => false),
  };
}

const rejected = /must not start with “-”/;

test("SSH values that look like options are rejected on every path", { skip }, async (t) => {
  const fake = await setup(t);
  for (const field of ["host", "username", "keyPath"] as const) {
    const profile = { ...ssh, [field]: "-oProxyCommand=evil" };
    await assert.rejects(fake.call("cm-save-profile", { profile }), rejected);
    await assert.rejects(fake.call("cm-connect-temporary", { workspaceId: "w", profile }), rejected);
    assert.match((await fake.call("cm-test-ssh", profile)).error!, rejected);
    await assert.rejects(createVerifiedKnownHosts(profile), rejected);

    // A profile already on disk, written before this check existed.
    await writeFile(join(fake.root, "cm-profiles.json"), JSON.stringify([profile]));
    const ctx = { ...fake.ctx, dataDirectory: fake.root };
    const handlers = new Map<string, (input: unknown) => unknown>();
    registerConnectionManagerHandlers({ ...ctx, handle: (name: string, handler: (input: unknown) => unknown) => {
      handlers.set(name, handler);
      return () => {};
    } } as unknown as PluginBackendContext);
    await assert.rejects(handlers.get("cm-set-active")!({ workspaceId: "w", profileId: "s" }) as Promise<unknown>, rejected);
  }
  assert.equal(await fake.ran(), false);
});

test("Docker context names and container ids that look like options are rejected", { skip }, async (t) => {
  const fake = await setup(t);
  const profile = { ...docker, contextName: " --host=tcp://evil" };
  await assert.rejects(fake.call("cm-save-profile", { profile }), rejected);
  await assert.rejects(fake.call("cm-connect-temporary", { workspaceId: "w", profile }), rejected);
  assert.match((await fake.call("cm-test-docker", profile)).error!, rejected);
  assert.match((await fake.call("cm-list-docker-containers", profile)).error!, rejected);
  assert.equal(await fake.ran(), false);

  await fake.call("cm-connect-temporary", { workspaceId: "w", profile: docker });
  const session = await fake.call("term-create-session", { workspaceId: "w", connectionType: "docker", profileId: "d", containerId: "--privileged" });
  assert.match(session.error!, rejected);
  assert.match((await executeTargetCommand(fake.ctx.dataDirectory, "true", { workspaceId: "w", containerId: "--privileged" })).error!, rejected);
  assert.deepEqual(fake.spawned, []);
});
