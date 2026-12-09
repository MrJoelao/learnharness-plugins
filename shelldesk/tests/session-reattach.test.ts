import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerConnectionManagerHandlers, resetActiveConnectionsForTest, setActiveConnection } from "../src/backend/connection-manager.ts";
import { registerTerminalManagerHandlers } from "../src/backend/terminal-manager.ts";
import { createSessionFeed, pickSessions } from "../src/core/terminal-reattach.ts";
import type { DockerProfile, SshProfile } from "../src/types/connection.ts";
import type { TerminalSession } from "../src/types/terminal.ts";

const ssh = (over: Partial<SshProfile> = {}): SshProfile => ({
  type: "ssh", id: "p", displayName: "S", host: "host", port: 22, username: "me", authMethod: "key",
  createdAt: "", updatedAt: "", ...over,
});
const docker = (over: Partial<DockerProfile> = {}): DockerProfile => ({
  type: "docker", id: "p", displayName: "D", endpoint: "unix:///a", createdAt: "", updatedAt: "", ...over,
});
const session = (id: string, over: Partial<TerminalSession> = {}, profileId = "p"): TerminalSession => ({
  id,
  workspaceId: "w",
  connectionType: "ssh",
  profile: ssh({ id: profileId }),
  status: "ready",
  cols: 80,
  rows: 24,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const target = { workspaceId: "w", connection: { type: "ssh" as const, profile: ssh() } };

test("the newest matching session is reattached and its duplicates are closed", () => {
  const picked = pickSessions([
    session("new", { createdAt: "2026-01-02T00:00:00.000Z" }),
    session("old"),
  ], target);
  assert.equal(picked.attach?.id, "new");
  assert.deepEqual(picked.close, ["old"]);
});

test("a workspace never takes or closes another workspace's session", () => {
  assert.deepEqual(pickSessions([session("theirs", { workspaceId: "other" })], target), { attach: undefined, close: [] });
});

test("sessions of a connection this workspace left are closed, not orphaned", () => {
  const picked = pickSessions([session("profile", {}, "q"), session("type", { connectionType: "docker" })], target);
  assert.equal(picked.attach, undefined);
  assert.deepEqual(picked.close.sort(), ["profile", "type"]);
});

test("a profile edited to point elsewhere never reattaches to the old target", () => {
  for (const edit of [{ host: "other" }, { port: 2200 }, { username: "you" }]) {
    const picked = pickSessions([session("old")], { workspaceId: "w", connection: { type: "ssh", profile: ssh(edit) } });
    assert.deepEqual(picked, { attach: undefined, close: ["old"] }, JSON.stringify(edit));
  }
  const old = session("old", { connectionType: "docker", profile: docker({ contextName: "a" }) });
  for (const edit of [{ endpoint: "unix:///b" }, { contextName: "b" }, { contextName: undefined }]) {
    const connection = { type: "docker" as const, profile: docker({ contextName: "a", ...edit }) };
    assert.deepEqual(pickSessions([old], { workspaceId: "w", connection }).close, ["old"], JSON.stringify(edit));
  }
  const renamed = { type: "docker" as const, profile: docker({ contextName: "a", displayName: "Renamed" }) };
  assert.equal(pickSessions([old], { workspaceId: "w", connection: renamed }).attach?.id, "old");
});

test("a Docker connection bound to a container only takes that container's session", () => {
  const old = session("old", { connectionType: "docker", profile: docker(), containerTarget: "a" });
  const connection = (containerId: string) => ({ type: "docker" as const, profile: docker(), meta: { containerId } });
  assert.equal(pickSessions([old], { workspaceId: "w", connection: connection("a") }).attach?.id, "old");
  assert.deepEqual(pickSessions([old], { workspaceId: "w", connection: connection("b") }).close, ["old"]);
});

test("disconnecting closes every session of the workspace", () => {
  const picked = pickSessions([session("a"), session("b", { workspaceId: "other" })], { workspaceId: "w" });
  assert.deepEqual(picked, { attach: undefined, close: ["a"] });
});

test("output arriving while a session is being attached is neither lost nor repeated", () => {
  const seen: string[] = [];
  const feed = createSessionFeed<string>((value) => seen.push(value));
  feed.receive("s", "in-snapshot", 1);
  feed.receive("other", "foreign", 9);
  feed.receive("s", "after-snapshot", 2);
  feed.receive("s", "status");
  assert.deepEqual(seen, []);
  feed.bind("s", 1);
  feed.receive("s", "late-duplicate", 1);
  feed.receive("s", "live", 3);
  feed.receive("other", "foreign", 10);
  assert.deepEqual(seen, ["after-snapshot", "status", "live"]);
});

async function backend(t: TestContext) {
  const ptys: Array<{ data(chunk: string): void; exit(code: number): void; killed: boolean }> = [];
  const globals = globalThis as { require?: unknown };
  const originalRequire = globals.require;
  globals.require = () => ({
    spawn() {
      let onData = (_chunk: string) => {};
      let onExit = (_event: { exitCode: number }) => {};
      const fake = { data: (chunk: string) => onData(chunk), exit: (exitCode: number) => onExit({ exitCode }), killed: false };
      ptys.push(fake);
      return {
        onData(listener: typeof onData) { onData = listener; },
        onExit(listener: typeof onExit) { onExit = listener; },
        write() {},
        resize() {},
        kill() { fake.killed = true; },
      };
    },
  });
  const dataDirectory = mkdtempSync(join(tmpdir(), "shelldesk-reattach-"));
  const handlers = new Map<string, (input: unknown) => any>();
  const emitted: Array<{ topic: string; data: any }> = [];
  const abort = new AbortController();
  const ctx = {
    dataDirectory,
    signal: abort.signal,
    events: { emit: (topic: string, data: unknown) => emitted.push({ topic, data }) },
    handle(name: string, handler: (input: unknown) => unknown) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as PluginBackendContext;
  resetActiveConnectionsForTest();
  registerConnectionManagerHandlers(ctx);
  registerTerminalManagerHandlers(ctx);
  t.after(() => { abort.abort(); globals.require = originalRequire; rmSync(dataDirectory, { recursive: true, force: true }); });
  const call = async (name: string, input?: unknown) => handlers.get(name)!(input);
  const { connection } = await call("cm-connect-temporary", {
    workspaceId: "w", profile: { type: "local", id: "", displayName: "Temp", shellPath: "/bin/sh", createdAt: "", updatedAt: "" },
  });
  const { sessionId } = await call("term-create-session", {
    connectionType: "local", profileId: connection.profile.id, workspaceId: "w",
  });
  for (const workspaceId of ["x", "y", "other", "slow", "b"]) setActiveConnection(connection, workspaceId);
  return { call, ptys, emitted, sessionId, connection, abort };
}

test("a temporary connection's session can be found and replayed after the window is gone", async (t) => {
  const { call, ptys, emitted, sessionId, connection } = await backend(t);
  ptys[0]!.data("città ");
  ptys[0]!.data("\ud83d");
  ptys[0]!.data("\ude00 €");

  assert.equal((await call("cm-get-active", { workspaceId: "w" })).profile.id, connection.profile.id);
  const { sessions } = await call("term-list-sessions");
  const picked = pickSessions(sessions, { workspaceId: "w", connection });
  assert.equal(picked.attach?.id, sessionId);

  const attached = await call("term-attach-session", { sessionId });
  assert.equal(Buffer.from(attached.scrollbackBase64, "base64").toString("utf8"), "città \ud83d\ude00 €");
  assert.equal(attached.seq, 3);
  assert.deepEqual(emitted.filter((event) => event.topic === "term-data").map((event) => event.data.seq), [1, 2, 3]);
});

test("a session whose process dies is reported as ended and is no longer offered", async (t) => {
  const { call, ptys, emitted, sessionId } = await backend(t);
  ptys[0]!.exit(255);
  const status = emitted.filter((event) => event.topic === "term-status").at(-1)!.data;
  assert.deepEqual(status, { sessionId, status: "error", errorMessage: "Exited with code 255" });
  assert.deepEqual((await call("term-list-sessions")).sessions, []);
});

test("closing a session kills its process", async (t) => {
  const { call, ptys, sessionId } = await backend(t);
  await call("term-close-session", { sessionId });
  assert.equal(ptys[0]!.killed, true);
  assert.deepEqual((await call("term-list-sessions")).sessions, []);
});

const create = (profileId: string, workspaceId = "w") => ({ connectionType: "local", profileId, workspaceId });

test("reopening while a session is being created yields that session, not a second one", async (t) => {
  const { call, ptys, connection } = await backend(t);
  const [first, second, elsewhere] = await Promise.all([
    call("term-create-session", create(connection.profile.id, "x")),
    call("term-create-session", create(connection.profile.id, "x")),
    call("term-create-session", create(connection.profile.id, "y")),
  ]);
  assert.equal(second.sessionId, first.sessionId);
  assert.notEqual(elsewhere.sessionId, first.sessionId);
  assert.equal(ptys.length, 3);
  // A finished creation is not reused.
  assert.notEqual((await call("term-create-session", create(connection.profile.id, "x"))).sessionId, first.sessionId);
});

test("deleting a profile closes its sessions in every workspace, also one still being created", async (t) => {
  const { call, ptys, connection } = await backend(t);
  await call("term-create-session", create(connection.profile.id, "other"));
  const slow = call("term-create-session", create(connection.profile.id, "slow"));
  await call("term-close-connection", { profileId: connection.profile.id });
  assert.equal((await slow).ok, false);
  assert.deepEqual(ptys.map((pty) => pty.killed), [true, true]);
  assert.deepEqual((await call("term-list-sessions")).sessions, []);
  // The next connection of the same profile works again.
  assert.equal((await call("term-create-session", create(connection.profile.id))).ok, true);
});

test("disconnecting one workspace keeps another workspace's sessions on the same profile", async (t) => {
  const { call, ptys, connection } = await backend(t);
  const slowB = call("term-create-session", create(connection.profile.id, "b"));
  await call("term-close-connection", { profileId: connection.profile.id, workspaceId: "w" });
  assert.equal((await slowB).ok, true, "a creation in another workspace is not cancelled");
  const remaining = (await call("term-list-sessions")).sessions as TerminalSession[];
  assert.deepEqual(remaining.map((s) => s.workspaceId), ["b"]);
  assert.deepEqual(ptys.map((pty) => pty.killed), [true, false]);
});

test("closing a connection needs a safe workspace id when one is given", async (t) => {
  const { call, ptys, connection } = await backend(t);
  await assert.rejects(async () => call("term-close-connection", { profileId: connection.profile.id, workspaceId: "../x" }), /workspaceId/);
  assert.equal(ptys[0]!.killed, false);
});

test("closing a connection leaves other connections alone", async (t) => {
  const { call, ptys } = await backend(t);
  await call("term-close-connection", { profileId: "another" });
  assert.equal(ptys[0]!.killed, false);
});

test("deactivation during a slow creation spawns nothing", async (t) => {
  const { call, ptys, connection, abort } = await backend(t);
  const slow = call("term-create-session", create(connection.profile.id, "slow"));
  abort.abort();
  assert.equal((await slow).ok, false);
  assert.equal(ptys.length, 1);
});
