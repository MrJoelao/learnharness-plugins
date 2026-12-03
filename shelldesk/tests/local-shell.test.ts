import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deserialiseProfile,
  validateLocalProfile,
} from "../src/core/connection-logic.ts";
import {
  buildLocalExecInvocation,
  buildLocalPtyArgs,
  buildLocalShellEnv,
  resolveLocalShell,
} from "../src/backend/local-shell.ts";

test("validateLocalProfile and deserialiseProfile support local shell profiles", () => {
  assert.deepEqual(validateLocalProfile({ displayName: "Shell locale" }), []);
  assert.equal(validateLocalProfile({ displayName: "  " }).length, 1);

  const profile = deserialiseProfile({
    type: "local",
    id: "local-1",
    displayName: "Shell locale",
    shellPath: "/bin/zsh",
    workingDirectory: "/tmp",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.deepEqual(profile, {
    type: "local",
    id: "local-1",
    displayName: "Shell locale",
    shellPath: "/bin/zsh",
    workingDirectory: "/tmp",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
});

test("local-shell helpers configure Windows 11, macOS, and Linux shells correctly", () => {
  assert.equal(resolveLocalShell(undefined, "darwin", {}), "/bin/zsh");
  assert.equal(resolveLocalShell(undefined, "linux", { SHELL: "/usr/bin/fish" }), "/usr/bin/fish");

  assert.deepEqual(buildLocalPtyArgs("/bin/zsh", "darwin"), ["-l"]);
  assert.deepEqual(buildLocalPtyArgs("pwsh.exe", "win32"), ["-NoLogo"]);
  assert.deepEqual(buildLocalPtyArgs("powershell.exe", "win32"), [
    "-NoLogo",
    "-NoExit",
    "-Command",
    "[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  ]);
  assert.deepEqual(buildLocalPtyArgs("cmd.exe", "win32"), ["/K", "chcp 65001 >nul"]);

  assert.deepEqual(buildLocalExecInvocation("ls -la", "/bin/zsh", "darwin", {}), {
    file: "/bin/zsh",
    args: ["-lc", "ls -la"],
  });
  assert.deepEqual(buildLocalExecInvocation("Get-ChildItem", "pwsh.exe", "win32", {}), {
    file: "pwsh.exe",
    args: ["-NoLogo", "-NoProfile", "-Command", "Get-ChildItem"],
  });
  assert.deepEqual(buildLocalExecInvocation("dir", "cmd.exe", "win32", {}), {
    file: "cmd.exe",
    args: ["/d", "/s", "/c", '"chcp 65001 >nul && dir"'],
    windowsVerbatimArguments: true,
  });

  assert.equal(buildLocalShellEnv({}, "darwin").LANG, "en_US.UTF-8");
});
