import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerConnectionManagerHandlers } from "../src/backend/connection-manager.ts";
import { EXIT_CODE_PROMPT_COMMAND } from "../src/backend/local-shell.ts";
import { executeTargetCommand } from "../src/backend/target-exec.ts";
import { registerTerminalManagerHandlers } from "../src/backend/terminal-manager.ts";

const DEFAULT_ENDPOINT = "unix:///var/run/docker.sock";
const CLI_NOT_FOUND = "docker CLI not found. Install Docker and ensure it is in PATH.";
const DAEMON_DOWN = "Connection refused. Is the Docker daemon running?";
const skip = process.platform === "win32";

interface Result { ok: boolean; error?: string }

/** Backend handlers with PATH limited to a directory holding an optional fake `docker`. */
async function setup(t: TestContext, script: string | null) {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-docker-"));
  const log = join(root, "calls");
  await writeFile(log, "");
  if (script !== null) {
    await writeFile(join(root, "docker"), `#!/bin/sh\necho "$*" >> '${log}'\n${script}\n`, { mode: 0o755 });
  }

  const ptyArgs: string[][] = [];
  const globals = globalThis as { require?: unknown };
  const originalRequire = globals.require;
  globals.require = () => ({
    spawn(_file: string, args: string[]) {
      ptyArgs.push(args);
      return { onData() {}, onExit() {}, kill() {}, write() {}, resize() {} };
    },
  });
  const originalEnv = { ...process.env };
  delete process.env.DOCKER_HOST;
  delete process.env.DOCKER_TLS_VERIFY;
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
    process.env = originalEnv;
    globals.require = originalRequire;
    await rm(root, { recursive: true, force: true });
  });

  const call = async <T = Result>(name: string, input: unknown) => await handlers.get(name)!(input) as T;
  return {
    ctx,
    call,
    ptyArgs,
    calls: async () => (await readFile(log, "utf8")).split("\n").filter(Boolean),
  };
}

function profile(extra: { endpoint?: string; contextName?: string } = {}) {
  const now = "2026-01-01T00:00:00.000Z";
  return { type: "docker", id: "d", displayName: "Docker", endpoint: DEFAULT_ENDPOINT, createdAt: now, updatedAt: now, ...extra };
}

const cases = [
  { name: "default endpoint leaves the CLI's current context", input: {}, prefix: [] },
  { name: "custom unix socket", input: { endpoint: "unix:///tmp/colima.sock" }, prefix: ["-H", "unix:///tmp/colima.sock"] },
  { name: "named pipe", input: { endpoint: "npipe:////./pipe/docker_engine" }, prefix: ["-H", "npipe:////./pipe/docker_engine"] },
  { name: "context name wins over the endpoint", input: { contextName: "orbstack" }, prefix: ["--context", "orbstack"] },
  { name: "context name is trimmed", input: { contextName: " orbstack " }, prefix: ["--context", "orbstack"] },
  { name: "blank context name is no context", input: { contextName: "  " }, prefix: [] },
];

for (const { name, input, prefix } of cases) {
  test(`docker target (test, list, terminal, exec): ${name}`, { skip }, async (t) => {
    const { ctx, call, calls, ptyArgs } = await setup(t, "");
    const target = profile(input);

    await call("cm-connect-temporary", { workspaceId: "w", profile: target });
    await call("cm-list-docker-containers", { endpoint: target.endpoint, contextName: target.contextName });
    const session = await call("term-create-session", { workspaceId: "w", connectionType: "docker", profileId: "d", containerId: "box" });
    assert.equal(session.ok, true, session.error);
    const exec = await executeTargetCommand(ctx.dataDirectory, "true", { workspaceId: "w", containerId: "box" });
    assert.equal(exec.ok, true, exec.error);

    const targeted = (await calls()).filter((line) => / (ps|exec) /.test(` ${line} `));
    const start = prefix.length ? `${prefix.join(" ")} ` : "";
    assert.equal(targeted.length, 3);
    assert.ok(targeted[0]!.startsWith(`${start}ps `), targeted[0]);
    assert.ok(targeted[1]!.startsWith(`${start}ps `), targeted[1]);
    assert.ok(targeted[2]!.startsWith(`${start}exec box `), targeted[2]);
    assert.deepEqual(ptyArgs[0]!.slice(0, prefix.length + 5), [...prefix, "exec", "-it", "-e", `PROMPT_COMMAND=${EXIT_CODE_PROMPT_COMMAND}`, "box"]);
  });
}

test("direct Docker TCP stays blocked", { skip }, async (t) => {
  const { call, calls } = await setup(t, "");
  const result = await call("cm-test-docker", { endpoint: "tcp://example.invalid:2375" });
  assert.equal(result.ok, false);
  assert.match(result.error!, /Direct Docker TCP is blocked/);
  assert.deepEqual(await calls(), []);
});

for (const host of ["tcp://example.invalid:2375", "http://example.invalid:2375", "example.invalid:2375"]) {
  test(`DOCKER_HOST without TLS is refused on every path: ${host}`, { skip }, async (t) => {
    const { ctx, call, calls, ptyArgs } = await setup(t, "");
    // Connect while allowed, then check the paths of an already active profile.
    await call("cm-connect-temporary", { workspaceId: "w", profile: profile() });
    const before = await calls();
    process.env.DOCKER_HOST = host;
    process.env.DOCKER_TLS_VERIFY = "";
    const refused = /DOCKER_HOST.*TCP without TLS.*Docker context/;

    for (const operation of ["cm-test-docker", "cm-list-docker-containers"]) {
      assert.match((await call(operation, { endpoint: DEFAULT_ENDPOINT })).error!, refused);
    }
    await assert.rejects(call("cm-connect-temporary", { workspaceId: "w", profile: profile() }), refused);
    assert.match((await call("term-create-session", { workspaceId: "w", connectionType: "docker", profileId: "d", containerId: "box" })).error!, refused);
    assert.match((await executeTargetCommand(ctx.dataDirectory, "true", { workspaceId: "w", containerId: "box" })).error!, refused);
    assert.equal(ptyArgs.length, 0);
    assert.deepEqual((await calls()).filter((line) => line !== "--version"), before);
  });
}

test("DOCKER_HOST is left to the CLI when it is local, SSH, TLS-verified or overridden", { skip }, async (t) => {
  const { call } = await setup(t, "");
  const cases: Array<[Record<string, string>, object]> = [
    [{ DOCKER_HOST: "unix:///tmp/colima.sock" }, {}],
    [{ DOCKER_HOST: "npipe:////./pipe/docker_engine" }, {}],
    [{ DOCKER_HOST: "ssh://me@host" }, {}],
    [{ DOCKER_HOST: "tcp://host:2376", DOCKER_TLS_VERIFY: "1" }, {}],
    [{ DOCKER_HOST: "tcp://host:2375" }, { contextName: "secure" }],
    [{ DOCKER_HOST: "tcp://host:2375" }, { endpoint: "unix:///tmp/colima.sock" }],
  ];
  for (const [env, input] of cases) {
    delete process.env.DOCKER_TLS_VERIFY;
    Object.assign(process.env, env);
    const result = await call("cm-test-docker", { endpoint: DEFAULT_ENDPOINT, ...input });
    assert.equal(result.ok, true, `${JSON.stringify(env)} ${result.error}`);
  }
});

test("a missing docker CLI is reported as such everywhere", { skip }, async (t) => {
  const { ctx, call } = await setup(t, null);

  assert.equal((await call("cm-test-docker", { endpoint: DEFAULT_ENDPOINT })).error, CLI_NOT_FOUND);
  assert.equal((await call("cm-test-docker", { endpoint: DEFAULT_ENDPOINT, contextName: "orbstack" })).error, CLI_NOT_FOUND);

  // Reach an active docker target without a CLI: restore it for the connection check only.
  const root = process.env.PATH!;
  await writeFile(join(root, "docker"), "#!/bin/sh\n", { mode: 0o755 });
  await call("cm-connect-temporary", { workspaceId: "w", profile: profile() });
  await rm(join(root, "docker"));

  const session = await call("term-create-session", { workspaceId: "w", connectionType: "docker", profileId: "d", containerId: "box" });
  assert.deepEqual(session, { ok: false, error: CLI_NOT_FOUND });
  const exec = await executeTargetCommand(ctx.dataDirectory, "true", { workspaceId: "w", containerId: "box" });
  assert.equal(exec.error, CLI_NOT_FOUND);
});

for (const stderr of [
  "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
  "failed to connect to the docker API at unix:///var/run/docker.sock; check if the daemon is running",
]) {
  test(`daemon-down message: ${stderr.slice(0, 30)}`, { skip }, async (t) => {
    const { call } = await setup(t, `echo '${stderr}' >&2; exit 1`);
    assert.equal((await call("cm-test-docker", { endpoint: DEFAULT_ENDPOINT })).error, DAEMON_DOWN);
  });
}

for (const [platform, expected] of [
  ["linux", "Permission denied connecting to Docker socket. Add your user to the docker group."],
  ["darwin", "Permission denied connecting to Docker. Check that Docker Desktop, Colima or OrbStack is running and accessible to your user."],
  ["win32", "Permission denied connecting to Docker. Check that Docker Desktop is running and accessible to your user."],
] as const) {
  test(`permission message on ${platform}`, { skip }, async (t) => {
    const { call } = await setup(t, "echo 'permission denied while trying to connect to the Docker daemon socket' >&2; exit 1");
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...original, value: platform });
    t.after(() => Object.defineProperty(process, "platform", original));
    assert.equal((await call("cm-test-docker", { endpoint: DEFAULT_ENDPOINT })).error, expected);
  });
}
