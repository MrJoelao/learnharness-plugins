import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerTerminalManagerHandlers, restoreSpawnHelperMode } from "../src/backend/terminal-manager.ts";

const skip = process.platform === "win32";
const HELPERS = ["prebuilds/darwin-arm64/spawn-helper", "build/Release/spawn-helper", "build/Debug/spawn-helper"];

/** A vendored node-pty whose helpers lost their mode, as cloud sync restores them. */
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-pty-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const helper of HELPERS) {
    await mkdir(join(root, helper, ".."), { recursive: true });
    await writeFile(join(root, helper), "", { mode: 0o644 });
  }
  const modes = () => Promise.all(HELPERS.map(async (helper) => (await stat(join(root, helper))).mode & 0o777));
  return { root, modes };
}

test("macOS spawn-helpers get their executable bit back", { skip }, async (t) => {
  const { root, modes } = await setup(t);
  restoreSpawnHelperMode(root, "darwin", "arm64");
  assert.deepEqual(await modes(), [0o755, 0o755, 0o755]);
});

test("a missing spawn-helper does not stop the others or throw", { skip }, async (t) => {
  const { root } = await setup(t);
  await rm(join(root, "prebuilds"), { recursive: true });
  restoreSpawnHelperMode(root, "darwin", "arm64");
  assert.equal((await stat(join(root, "build/Release/spawn-helper"))).mode & 0o777, 0o755);
});

test("other platforms are left alone", { skip }, async (t) => {
  const { root, modes } = await setup(t);
  restoreSpawnHelperMode(root, "linux", "arm64");
  assert.deepEqual(await modes(), [0o644, 0o644, 0o644]);
});

test("when node-pty cannot load, every terminal handler says why", async (t) => {
  const globals = globalThis as { require?: unknown };
  const originalRequire = globals.require;
  globals.require = () => { throw new Error("NODE_MODULE_VERSION mismatch"); };
  t.after(() => { globals.require = originalRequire; });

  const handlers = new Map<string, (input: unknown) => unknown>();
  registerTerminalManagerHandlers({
    handle(name: string, handler: (input: unknown) => unknown) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as PluginBackendContext);

  assert.deepEqual([...handlers.keys()].sort(), [
    "term-attach-session", "term-close-connection", "term-close-session", "term-create-session", "term-get-session",
    "term-input", "term-list-sessions", "term-resize",
  ]);
  for (const handler of handlers.values()) {
    assert.deepEqual(await handler({}), { ok: false, error: "node-pty could not be loaded: NODE_MODULE_VERSION mismatch" });
  }
});
