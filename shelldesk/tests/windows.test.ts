import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { isNodePtyRuntimeFile } from "../scripts/node-pty-files.mjs";
import { hostVerificationArgs } from "../src/backend/host-keys.ts";
import { buildLocalExecInvocation, ptyExecutable } from "../src/backend/local-shell.ts";

test("every file node-pty loads or launches on Windows is vendored, without debug symbols", () => {
  for (const name of ["conpty.node", "conpty_console_list.node", "pty.node", "winpty.dll", "winpty-agent.exe", "conpty.dll", "OpenConsole.exe", "spawn-helper"]) {
    assert.equal(isNodePtyRuntimeFile(join("prebuilds", "win32-x64", name)), true, name);
  }
  for (const name of ["conpty.pdb", "winpty-agent.pdb", "pty.lib", "pty.obj", "binding.sln"]) {
    assert.equal(isNodePtyRuntimeFile(join("build", "Release", name)), false, name);
  }
});

test("PTY commands carry .exe on Windows: node-pty searches PATH for the exact file name", () => {
  assert.equal(ptyExecutable("ssh", "win32"), "ssh.exe");
  assert.equal(ptyExecutable("docker", "win32"), "docker.exe");
  assert.equal(ptyExecutable("pwsh", "win32"), "pwsh.exe");
  assert.equal(ptyExecutable("pwsh.exe", "win32"), "pwsh.exe");
  assert.equal(ptyExecutable("C:\\Program Files\\Git\\bin\\bash.exe", "win32"), "C:\\Program Files\\Git\\bin\\bash.exe");
  assert.equal(ptyExecutable("ssh", "linux"), "ssh");
});

test("a known_hosts path with spaces stays one ssh option value", () => {
  assert.ok(hostVerificationArgs("/tmp/John Doe/known_hosts", "linux").includes('UserKnownHostsFile="/tmp/John Doe/known_hosts"'));
  const windows = "C:\\Users\\John Doe\\AppData\\Local\\Temp\\shelldesk-ssh-1\\known_hosts";
  const option = 'UserKnownHostsFile="C:/Users/John Doe/AppData/Local/Temp/shelldesk-ssh-1/known_hosts"';
  assert.ok(hostVerificationArgs(windows, "win32").includes(option));
  // node-pty builds the Windows command line itself; the quotes must survive it.
  const { argsToCommandLine } = createRequire(import.meta.url)("node-pty/lib/windowsPtyAgent");
  assert.equal(argsToCommandLine("ssh.exe", [option]), `ssh.exe "${option.replaceAll('"', '\\"')}"`);
});

test("cmd.exe receives the command line verbatim, so quotes inside it survive", () => {
  const cmd = buildLocalExecInvocation('dir "C:\\Program Files"', "cmd.exe", "win32");
  assert.deepEqual(cmd.args, ["/d", "/s", "/c", '"chcp 65001 >nul && dir "C:\\Program Files""']);
  assert.equal(cmd.windowsVerbatimArguments, true);
  assert.equal(buildLocalExecInvocation("dir", "pwsh.exe", "win32").windowsVerbatimArguments, undefined);
});
