import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import {
  getActiveConnection,
  parseActiveFile,
  registerConnectionManagerHandlers,
  resetActiveConnectionsForTest,
  restoreActiveConnections,
  setActiveConnection,
} from "../src/backend/connection-manager.ts";
import type { ActiveConnection } from "../src/types/connection.ts";

const conn = (id: string): ActiveConnection => ({
  type: "local",
  profile: { type: "local", id, displayName: id, shellPath: "/bin/sh", createdAt: "", updatedAt: "" },
  connectedAt: "",
  meta: {},
});

beforeEach(() => resetActiveConnectionsForTest());

test("each workspace sees only its own active connection", () => {
  setActiveConnection(conn("a"), "ws-a");
  setActiveConnection(conn("b"), "ws-b");
  assert.equal(getActiveConnection("ws-a")?.profile.id, "a");
  assert.equal(getActiveConnection("ws-b")?.profile.id, "b");
  setActiveConnection(null, "ws-a");
  assert.equal(getActiveConnection("ws-a"), null);
  assert.equal(getActiveConnection("ws-b")?.profile.id, "b");
});

test("a workspace with no connection of its own sees none, and a missing workspace sees none", () => {
  setActiveConnection(conn("a"), "ws-a");
  assert.equal(getActiveConnection("ws-new"), null);
  assert.equal(getActiveConnection(undefined), null);
  setActiveConnection(null, "ws-a");
  assert.equal(getActiveConnection("ws-a"), null);
});

const tempDirs: string[] = [];
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function backend(seed?: ActiveConnection[]) {
  const dataDirectory = await mkdtemp(join(tmpdir(), "shelldesk-active-"));
  tempDirs.push(dataDirectory);
  if (seed) {
    const workspaces = Object.fromEntries(seed.map((c, i) => [`ws-${"ab"[i]}`, c]));
    await writeFile(join(dataDirectory, "cm-active.json"), JSON.stringify({ version: 2, workspaces }));
  }
  const handlers = new Map<string, (input: unknown) => unknown>();
  const ctx = {
    dataDirectory,
    handle: (name: string, fn: (input: unknown) => unknown) => { handlers.set(name, fn); return () => handlers.delete(name); },
  } as unknown as PluginBackendContext;
  registerConnectionManagerHandlers(ctx);
  const call = (name: string, input?: unknown) => Promise.resolve(handlers.get(name)!(input));
  const localProfile = (id: string) => ({ type: "local", id, displayName: id, shellPath: "/bin/sh", createdAt: "", updatedAt: "" });
  return { dataDirectory, call, localProfile };
}

test("after a restart each workspace gets back only its own connection", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("pa") });
  await call("cm-save-profile", { profile: localProfile("pb") });
  await call("cm-set-active", { profileId: "pa", workspaceId: "ws-a" });
  await call("cm-set-active", { profileId: "pb", workspaceId: "ws-b" });

  resetActiveConnectionsForTest();
  await restoreActiveConnections(dataDirectory);

  assert.equal(getActiveConnection("ws-a")?.profile.id, "pa");
  assert.equal(getActiveConnection("ws-b")?.profile.id, "pb");
  assert.equal(getActiveConnection("ws-other"), null, "no workspace inherits another's target");
  assert.equal(getActiveConnection(undefined), null);
});

test("disconnecting one workspace keeps the other's saved connection", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("pa") });
  await call("cm-save-profile", { profile: localProfile("pb") });
  await call("cm-set-active", { profileId: "pa", workspaceId: "ws-a" });
  await call("cm-set-active", { profileId: "pb", workspaceId: "ws-b" });
  await call("cm-disconnect", { workspaceId: "ws-b" });

  resetActiveConnectionsForTest();
  await restoreActiveConnections(dataDirectory);

  assert.equal(getActiveConnection("ws-a")?.profile.id, "pa");
  assert.equal(getActiveConnection("ws-b"), null);
});

test("a legacy single-connection file is dropped: no workspace gets it, and the next save overwrites it", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await writeFile(join(dataDirectory, "cm-active.json"), JSON.stringify(conn("LEGACY-X")));
  await restoreActiveConnections(dataDirectory);
  assert.equal(getActiveConnection("ws-a"), null);
  assert.equal(getActiveConnection("ws-new"), null);

  await call("cm-save-profile", { profile: localProfile("pa") });
  await call("cm-set-active", { profileId: "pa", workspaceId: "ws-a" });
  const written = await readFile(join(dataDirectory, "cm-active.json"), "utf8");
  assert.doesNotMatch(written, /LEGACY-X/);
  assert.deepEqual(Object.keys(JSON.parse(written)).sort(), ["version", "workspaces"]);

  resetActiveConnectionsForTest();
  await restoreActiveConnections(dataDirectory);
  assert.equal(getActiveConnection("ws-a")?.profile.id, "pa");
  assert.equal(getActiveConnection("ws-new"), null);
});

test("parseActiveFile rejects malformed entries instead of trusting them", () => {
  assert.deepEqual(parseActiveFile(null), { workspaces: {} });
  assert.deepEqual(parseActiveFile("x"), { workspaces: {} });
  const parsed = parseActiveFile({ version: 2, workspaces: { good: conn("g"), bad: { type: "ssh" }, worse: 7 } });
  assert.deepEqual(Object.keys(parsed.workspaces), ["good"]);
  assert.deepEqual(parseActiveFile(conn("legacy")), { workspaces: {} });
  assert.deepEqual(parseActiveFile({ version: 2, unscoped: conn("u"), workspaces: {} }), { workspaces: {} });
});

test("a temporary connection is never persisted, even when another workspace saves", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-connect-temporary", { profile: localProfile("TEMP-ONLY"), workspaceId: "ws-b" });
  await call("cm-save-profile", { profile: localProfile("saved") });
  await call("cm-set-active", { profileId: "saved", workspaceId: "ws-a" });
  assert.equal(getActiveConnection("ws-b")?.profile.id, "TEMP-ONLY", "still connected in memory");

  assert.doesNotMatch(await readFile(join(dataDirectory, "cm-active.json"), "utf8"), /TEMP-ONLY/);
  resetActiveConnectionsForTest();
  await restoreActiveConnections(dataDirectory);
  assert.equal(getActiveConnection("ws-a")?.profile.id, "saved");
  assert.equal(getActiveConnection("ws-b"), null);
});

test("concurrent saves leave a complete file and no temp files", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("pa") });
  await call("cm-save-profile", { profile: localProfile("pb") });
  await Promise.all([
    call("cm-set-active", { profileId: "pa", workspaceId: "ws-a" }),
    call("cm-set-active", { profileId: "pb", workspaceId: "ws-b" }),
  ]);
  resetActiveConnectionsForTest();
  await restoreActiveConnections(dataDirectory);
  assert.equal(getActiveConnection("ws-a")?.profile.id, "pa");
  assert.equal(getActiveConnection("ws-b")?.profile.id, "pb");
  assert.deepEqual((await readdir(dataDirectory)).filter((f) => f.endsWith(".tmp")), []);
});

test("an unsafe workspace id is rejected and nothing is persisted", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("pa") });
  await assert.rejects(call("cm-set-active", { profileId: "pa", workspaceId: "__proto__/x" }), /workspace/i);
  await assert.rejects(call("cm-set-active", { profileId: "pa", workspaceId: "a b" }), /workspace/i);
  assert.equal(getActiveConnection("__proto__/x"), null);
  assert.deepEqual((await readdir(dataDirectory)).filter((f) => f.startsWith("cm-active")), []);
  await call("cm-set-active", { profileId: "pa", workspaceId: "workspace_0a1b-2c" });
  assert.equal(getActiveConnection("workspace_0a1b-2c")?.profile.id, "pa");
});

test("boot restore does not overwrite a connection set meanwhile", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("old") });
  await call("cm-save-profile", { profile: localProfile("new") });
  await call("cm-set-active", { profileId: "old", workspaceId: "ws-a" });
  resetActiveConnectionsForTest();
  setActiveConnection(conn("new"), "ws-a");
  await restoreActiveConnections(dataDirectory);
  assert.equal(getActiveConnection("ws-a")?.profile.id, "new");
});

test("a write right after boot waits for restore and keeps the other workspaces' saved connections", async () => {
  const { dataDirectory, call } = await backend([conn("pa"), conn("pb")]);
  await call("cm-disconnect", { workspaceId: "ws-a" });
  const saved = parseActiveFile(JSON.parse(await readFile(join(dataDirectory, "cm-active.json"), "utf8")));
  assert.deepEqual(Object.keys(saved.workspaces), ["ws-b"]);
});

test("a temporary connect replaces the saved one on disk too", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("Y") });
  await call("cm-set-active", { profileId: "Y", workspaceId: "ws-w" });
  await call("cm-connect-temporary", { profile: localProfile("X"), workspaceId: "ws-w" });
  assert.deepEqual((await readdir(dataDirectory)).filter((f) => f.startsWith("cm-active")), []);
  resetActiveConnectionsForTest();
  await restoreActiveConnections(dataDirectory);
  assert.equal(getActiveConnection("ws-w"), null);
});

test("a failed write rejects, leaves no temp file, and a later write succeeds", async () => {
  const { dataDirectory, call, localProfile } = await backend();
  await call("cm-save-profile", { profile: localProfile("pa") });
  const target = join(dataDirectory, "cm-active.json");
  await mkdir(target);
  await assert.rejects(call("cm-set-active", { profileId: "pa", workspaceId: "ws-a" }));
  assert.deepEqual((await readdir(dataDirectory)).filter((f) => f.endsWith(".tmp")), []);
  await rm(target, { recursive: true });
  await call("cm-set-active", { profileId: "pa", workspaceId: "ws-a" });
  assert.deepEqual(Object.keys(parseActiveFile(JSON.parse(await readFile(target, "utf8"))).workspaces), ["ws-a"]);
});
