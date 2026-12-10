import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerConnectionManagerHandlers } from "../src/backend/connection-manager.ts";
import { buildLocalShellEnv, sanitizeChildEnv } from "../src/backend/local-shell.ts";
import { executeTargetCommand } from "../src/backend/target-exec.ts";
import { registerTerminalManagerHandlers } from "../src/backend/terminal-manager.ts";

// The first test points TMPDIR at a directory it later removes.
const TMP = tmpdir();

const HOST_ONLY = {
  NODE_ENV: "production",
  PORT: "4317",
  HOSTNAME: "127.0.0.1",
  ELECTRON_RUN_AS_NODE: "1",
  LH_DESKTOP_API_SECRET: "x",
  LH_AUTH_FILE: "x",
  LH_DATA_DIR: "x",
  OPENROUTER_API_KEY: "x",
  HF_TOKEN: "x",
  APP_CLIENT_SECRET: "x",
  __NEXT_PRIVATE_STANDALONE_CONFIG: "{}",
};

const KEPT = {
  HOME: "/home/user",
  SHELL: "/bin/bash",
  SSH_AUTH_SOCK: "/tmp/agent.sock",
  LANG: "de_DE.UTF-8",
  DOCKER_HOST: "unix:///run/docker.sock",
  // Near misses of the removal rule.
  PORTAL: "1",
  NODE_ENVIRONMENT: "1",
  MY_LH_FLAG: "1",
  TOKENIZERS_PARALLELISM: "false",
  SECRET_SERVICE: "1",
  __NEXTAUTH: "1",
};

test("sanitizeChildEnv removes app internals and secrets, keeps everything else", () => {
  assert.deepEqual(sanitizeChildEnv({ ...HOST_ONLY, ...KEPT, UNSET: undefined }, "linux"), KEPT);
  assert.deepEqual(buildLocalShellEnv({ ...HOST_ONLY, ...KEPT }, "linux"), KEPT);
});

test("sanitizeChildEnv matches names case-insensitively on Windows only", () => {
  const env = { Node_Env: "production", Port: "1", electron_run_as_node: "1", lh_data_dir: "x", Gh_Token: "x", __Next_Private: "x", Path: "C:\\bin" };
  assert.deepEqual(sanitizeChildEnv(env, "win32"), { Path: "C:\\bin" });
  assert.deepEqual(sanitizeChildEnv(env, "linux"), env);
});

test("no ShellDesk child process receives host-only variables", { skip: process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-env-"));
  const bin = join(root, "bin");
  const dumps = join(root, "dumps");
  await mkdir(bin);
  await mkdir(dumps);
  const tmp = join(root, "tmp");
  await mkdir(tmp);
  const fakes = {
    docker: "",
    ssh: "",
    "ssh-keyscan": "echo 'host ssh-ed25519 AAAA'",
    "ssh-keygen": "echo '256 SHA256:abc host (ED25519)'",
    "fake-shell": "",
  };
  for (const [name, body] of Object.entries(fakes)) {
    await writeFile(join(bin, name), `#!/bin/sh\n/usr/bin/env > "$DUMP_DIR/${name}.$$"\n${body}\n`, { mode: 0o755 });
  }

  const originalEnv = { ...process.env };
  const ptySpawns: Array<{ file: string; args: string[]; env: Record<string, string> }> = [];
  const globals = globalThis as { require?: unknown };
  const originalRequire = globals.require;
  globals.require = () => ({
    spawn(file: string, args: string[], options: { env: Record<string, string> }) {
      ptySpawns.push({ file, args, env: options.env });
      return { onData() {}, onExit() {}, kill() {}, write() {}, resize() {} };
    },
  });
  Object.assign(process.env, HOST_ONLY, { DUMP_DIR: dumps, TMPDIR: tmp, PATH: `${bin}${delimiter}${process.env.PATH}` });
  // As when the app is started from the macOS Dock.
  delete process.env.LANG;
  t.after(async () => {
    process.env = originalEnv;
    globals.require = originalRequire;
    await rm(root, { recursive: true, force: true });
  });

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
  t.after(() => abort.abort());

  const profiles = [
    { type: "docker", id: "d", displayName: "Docker", endpoint: "unix:///var/run/docker.sock", contextName: "ctx" },
    { type: "ssh", id: "s", displayName: "SSH", host: "host", port: 22, username: "me", authMethod: "key", keyPath: "/nonexistent/key" },
    { type: "local", id: "l", displayName: "Local", shellPath: join(bin, "fake-shell") },
  ];
  for (const profile of profiles) {
    const now = "2026-01-01T00:00:00.000Z";
    await handlers.get("cm-connect-temporary")!({ workspaceId: "w", profile: { ...profile, createdAt: now, updatedAt: now } });
    const created = await handlers.get("term-create-session")!({
      workspaceId: "w", connectionType: profile.type, profileId: profile.id, containerId: "box",
    });
    assert.equal((created as { ok: boolean }).ok, true, JSON.stringify(created));
    const result = await executeTargetCommand(ctx.dataDirectory, "true", { workspaceId: "w", containerId: "box" });
    assert.equal(result.ok, true, JSON.stringify(result));
  }

  const spawned = await Promise.all((await readdir(dumps)).map(async (file) => ({
    name: file.slice(0, file.lastIndexOf(".")),
    env: Object.fromEntries((await readFile(join(dumps, file), "utf8")).split("\n").map((line) => {
      const separator = line.indexOf("=");
      return [line.slice(0, separator), line.slice(separator + 1)];
    })),
  })));
  assert.deepEqual([...new Set(spawned.map((child) => child.name))].sort(), Object.keys(fakes).sort());
  assert.deepEqual(ptySpawns.map((child) => child.file), ["docker", "ssh", join(bin, "fake-shell")]);

  const leaks = [...spawned, ...ptySpawns.map((child) => ({ name: `pty ${child.file}`, env: child.env }))]
    .flatMap((child) => Object.keys(HOST_ONLY).filter((key) => key in child.env).map((key) => `${child.name}: ${key}`));
  assert.deepEqual([...new Set(leaks)], []);
  assert.deepEqual(ptySpawns.map((child) => child.env.LANG), ["en_US.UTF-8", "en_US.UTF-8", "en_US.UTF-8"]);

  // Run the locale line of the container bootstrap against different `locale -a` answers.
  const localeLine = ptySpawns[0]!.args.at(-1)!.split("\nif command -v bash")[0]!;
  const lang = async (locales: string | null, current = "") => {
    const path = await mkdtemp(join(root, "locale-"));
    await symlink("/usr/bin/grep", join(path, "grep"));
    if (locales !== null) {
      await writeFile(join(path, "locale"), `#!/bin/sh\nprintf '${locales}'\n`, { mode: 0o755 });
    }
    return execFileSync("/bin/sh", ["-c", `${localeLine}; printf %s "$LANG"`], {
      env: { PATH: path, LANG: current }, encoding: "utf8",
    });
  };
  assert.equal(await lang("C\\nC.utf8\\nPOSIX\\n"), "C.UTF-8");
  assert.equal(await lang("C\\nC.UTF-8\\n"), "C.UTF-8");
  assert.equal(await lang(null), "C.UTF-8");
  assert.equal(await lang("C\\nPOSIX\\nen_US.utf8\\n"), "");
  assert.equal(await lang("C.utf8\\n", "de_DE.UTF-8"), "de_DE.UTF-8");

  // The fake SSH terminal never exits: deactivation has to remove its known_hosts.
  abort.abort();
  assert.deepEqual(await readdir(tmp), []);
});

test("local bash installs the exit-code hook through an rcfile, not the environment", async () => {
  const { buildLocalPtyArgs, usesBashRcfile, bashRcfile } = await import("../src/backend/local-shell.ts");
  assert.equal(usesBashRcfile("/bin/bash", "linux"), true);
  assert.equal(usesBashRcfile("/bin/zsh", "linux"), false);
  assert.equal(usesBashRcfile("bash.exe", "win32"), false);
  assert.deepEqual(buildLocalPtyArgs("/bin/bash", "linux", "/tmp/x/bashrc"), ["--rcfile", "/tmp/x/bashrc", "-i"]);
  assert.deepEqual(buildLocalPtyArgs("/bin/zsh", "linux", "/tmp/x/bashrc"), ["-l"]);

  const login = bashRcfile("login");
  // A login bash's startup files, read before the hook so they cannot replace it.
  assert.ok(login.indexOf(". /etc/profile") < login.indexOf(". ~/.bash_profile"));
  assert.ok(login.indexOf(". ~/.profile") < login.indexOf("__shelldesk_osc133()"));
  assert.ok(!login.includes(".bashrc"));
  const interactive = bashRcfile("interactive");
  assert.ok(interactive.startsWith("[ -r ~/.bashrc ] && . ~/.bashrc\n"));
  for (const rc of [login, interactive]) {
    assert.match(rc, /PROMPT_COMMAND=\(__shelldesk_osc133 "\$\{PROMPT_COMMAND\[@\]\}"\)/);
    assert.match(rc, /export -n PROMPT_COMMAND\n$/);
    assert.ok(!rc.includes("__lh_ec"));
  }
});

test("docker exec reads the hook from a heredoc, with no PROMPT_COMMAND in its environment", async () => {
  const { bashRcfile } = await import("../src/backend/local-shell.ts");
  const { dockerExecArgs } = await import("../src/backend/terminal-manager.ts");
  const args = dockerExecArgs("web1");
  assert.deepEqual(args.slice(0, 5), ["exec", "-it", "web1", "sh", "-c"]);
  assert.ok(!args.includes("-e"));
  const bootstrap = args[5]!;
  assert.ok(bootstrap.includes(`exec bash --rcfile /dev/fd/3 -i 3<<'SHELLDESK_RC'\nexec 3<&-\n${bashRcfile("interactive")}SHELLDESK_RC\n`));
  assert.ok(bootstrap.includes("\nexec bash -i\n"));
  assert.ok(bootstrap.endsWith("\nexec sh -i"));
});

test("the login rcfile reports exit codes ahead of the user's own unexported prompt hooks", { skip: process.platform === "win32" }, async () => {
  const { execFileSync: run } = await import("node:child_process");
  const { bashRcfile } = await import("../src/backend/local-shell.ts");
  const home = await mkdtemp(join(TMP, "shelldesk-rc-home-"));
  try {
    await writeFile(join(home, ".bash_profile"), "PROMPT_COMMAND='echo user=$?'\n");
    const rc = join(home, "rc");
    await writeFile(rc, bashRcfile("login"));
    // Interactive bash runs PROMPT_COMMAND before each prompt even without a terminal.
    const out = run("bash", ["--rcfile", rc, "-i"], {
      input: "false\nprintenv PROMPT_COMMAND || echo unexported\n",
      env: { HOME: home, PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    });
    // The host's /etc/profile may print too.
    assert.ok(out.endsWith("\x1b]133;D;1\x07user=1\nunexported\n\x1b]133;D;0\x07user=0\n"), JSON.stringify(out));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
