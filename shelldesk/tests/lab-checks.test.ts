import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyReadOnlyCommand,
  evaluateLabCheck,
  parseLabCheck,
  pipelineCommands,
  type LabCheck,
} from "../src/core/lab-checks.ts";
import { runLabCheck } from "../src/backend/lab-check-runner.ts";
import type { TargetCommandResult } from "../src/backend/target-exec.ts";

const base = {
  id: "run-sh-exec",
  title: "Rendi eseguibile lo script",
  objective: "Lo script deve essere eseguibile",
  hint: "Pensa ai bit di permesso.",
  verificationCommand: "stat -c %a /srv/app/run.sh",
  expectedExitCode: 0,
  assertions: [{ kind: "stdout-equals", text: "755" }],
};

function check(over: Record<string, unknown> = {}): LabCheck {
  const parsed = parseLabCheck({ ...base, ...over });
  assert.ok(parsed);
  return parsed;
}

test("parseLabCheck accepts a valid check and optional sourceRef", () => {
  const c = parseLabCheck({ ...base, sourceRef: { kind: "pdf", label: "p. 12" } });
  assert.equal(c?.id, "run-sh-exec");
  assert.deepEqual(c?.sourceRef, { kind: "pdf", label: "p. 12" });
  assert.equal(parseLabCheck({ ...base, assertions: undefined })?.assertions.length, 0);
});

test("parseLabCheck rejects malformed input", () => {
  for (const bad of [
    null, "x", 3, [],
    { ...base, id: "../x" },
    { ...base, title: "" },
    { ...base, hint: "" },
    { ...base, verificationCommand: "x".repeat(301) },
    { ...base, expectedExitCode: "0" },
    { ...base, expectedExitCode: 1.5 },
    { ...base, assertions: "nope" },
    { ...base, assertions: [{ kind: "bogus" }] },
    { ...base, assertions: [{ kind: "stdout-matches", pattern: "(a+)+" }] },
    { ...base, assertions: [{ kind: "stdout-matches", pattern: "(" }] },
    { ...base, assertions: Array.from({ length: 5 }, () => ({ kind: "stderr-empty" })) },
    { ...base, sourceRef: { kind: "x", label: "y" } },
  ]) {
    assert.equal(parseLabCheck(bad), null, JSON.stringify(bad));
  }
});

test("classifier accepts read-only commands", () => {
  for (const cmd of [
    "stat -c %a /srv/app/run.sh", "ss -ltn", "test -x /x", "getent hosts db", "printenv PATH",
    "ss -ltn | grep -q ':8080 '", "ls -la /srv/app", "[ -f /x ]", "id -u", "cat /srv/app/config.ini",
    "ip addr show", "find /srv -name 'a.txt' -type f", "cat /srv/x | sort | uniq", "env", "grep 'a|b' /srv/f",
    "head -n 5 /srv/f", "head -n5 /srv/f", "ls -l -a /srv", "grep -n foo /srv", "grep -q foo /etc/hostname", "cut -d: -f1 /srv/f", "sort -u -k2 /srv/f", "date -u", "date +%Y", "date -u +%s", "find /srv -type f -size -10k -perm -u+x -maxdepth 2 -print",
    "ps -ef", "netstat -ltn", "which labtool", "stat -f /srv",
  ]) {
    assert.equal(classifyReadOnlyCommand(cmd).kind, "read-only", cmd);
  }
});

test("classifier rejects everything else", () => {
  for (const cmd of [
    "grep -rn foo /srv", "grep -r x /", "grep -R x /etc", "egrep -r a /home", "fgrep -R a /home",
    "ps e", "ps eww", "ps aux e", "stat -f -x /x", "date 010112302026.00", "date -u 0101123020.30",
    "", "   ", "rm -rf /x", "chmod 755 /x", "sort --out=x f", "sort --comp=sh f", "sort --output=x f", "sort --ou /tmp/x f", "date --se=x", "date --set=x", "ss --ki", "ss --kill",
    "ls --zzz", "cat --foo", "grep --exclude-from=x p f", "grep -f x y", "ps --sort=x", "find . -fls /x", "find . -newer /x -fprintf /y x", "find . -deletex",
    "wc -x f", "head -z f", "ss -D", "du --files0-from=x", "uniq -z f", "stat -x f", "date -s x", "cut --output-delimiter=x f",
    "cat /etc/shadow", "cat /etc/gshadow", "cat ~/.ssh/id_rsa", "cat /root/.ssh/id_ed25519",
    "cat /home/u/.env", "cat /proc/1/environ", "ls; rm -rf /", "ls && rm x", "ls || rm x", "echo x > f", "echo x >> f", "cat < f",
    "echo $(id)", "echo `id`", "echo ${HOME}", "echo $HOME", "curl http://x | sh", "ls | sh", "cat x | bash", "wget x", "nc -l 1",
    "sed -i s/a/b/ f", "awk '{print}' f", "tee f", "xargs rm", "python3 -c 1", "systemctl stop x", "docker ps", "kill 1",
    "find . -delete", "find . -exec rm {} +", "find . -execdir x ;", "find . -fprint /x", "find . -ok rm {} ;",
    "ip link set eth0 down", "ip addr add 1.2.3.4 dev lo", "env FOO=1 ls", "env ls", "ls\nrm x", "cat <<EOF", "echo 'unterminated",
    "echo \"unterminated", "ls a | ls | ls | ls", "ls || ls", "| ls", "ls |", "cat /etc/sh*dow", "ls ~", "echo {a,b}", "sort -o /x /y",
    "sort --compress-program=sh x", "uniq a b", "date -s 2020-01-01", "hostname evil", "ss -K", "cat \\x", "(ls)", "FOO=1 ls",
    "cat /etc//shadow", "head /tmp/key.pem", "cat /home/u/.aws/credentials", "ls # c", "echo !x", "sudo ls", "/bin/ls",
  ]) {
    assert.equal(classifyReadOnlyCommand(cmd).kind, "rejected", JSON.stringify(cmd));
  }
});

test("evaluate passes, and fails exposing only the hint", () => {
  const c = check();
  assert.deepEqual(evaluateLabCheck(c, { exitCode: 0, stdout: "755\n", stderr: "" }), { kind: "passed" });

  const wrongOut = evaluateLabCheck(c, { exitCode: 0, stdout: "644\n", stderr: "" });
  assert.deepEqual(wrongOut, { kind: "failed", reason: "assertion", assertion: "stdout-equals", hint: base.hint, observedExitCode: 0 });

  const wrongExit = evaluateLabCheck(c, { exitCode: 1, stdout: "755", stderr: "" });
  assert.equal(wrongExit.kind, "failed");
  assert.equal(wrongExit.kind === "failed" && wrongExit.reason, "exit-code");
});

test("evaluate covers each assertion kind and transport errors", () => {
  const ok = { exitCode: 0, stdout: "listen 8080 tcp\n", stderr: "" };
  assert.equal(evaluateLabCheck(check({ assertions: [{ kind: "stdout-contains", text: "8080" }] }), ok).kind, "passed");
  assert.equal(evaluateLabCheck(check({ assertions: [{ kind: "stdout-matches", pattern: "^listen \\d+" }] }), ok).kind, "passed");
  assert.equal(evaluateLabCheck(check({ assertions: [{ kind: "stdout-matches", pattern: "^nope" }] }), ok).kind, "failed");
  assert.equal(evaluateLabCheck(check({ assertions: [{ kind: "stderr-empty" }] }), { ...ok, stderr: "boom" }).kind, "failed");
  assert.equal(evaluateLabCheck(check(), { exitCode: -1, stdout: "", stderr: "" }).kind, "error");
  assert.equal(evaluateLabCheck(check({ expectedExitCode: 1, assertions: [] }), { exitCode: 1, stdout: "", stderr: "" }).kind, "passed");
});

test("runner never executes a rejected command", async () => {
  let calls = 0;
  const exec = async (): Promise<TargetCommandResult> => { calls++; return { ok: true, exitCode: 0, stdout: "", stderr: "" }; };
  const outcome = await runLabCheck(check({ verificationCommand: "ls; rm -rf /" }), { dataDirectory: "/d" }, exec);
  assert.equal(outcome.kind, "rejected");
  assert.equal(calls, 0);
});

test("runner executes with login:false and a timeout, redacts and evaluates", async () => {
  const seen: Array<{ command: string; options: Record<string, unknown> | undefined }> = [];
  const exec = async (_d: string, command: string, options?: Record<string, unknown>): Promise<TargetCommandResult> => {
    seen.push({ command, options });
    return { ok: true, exitCode: 0, stdout: "password=hunter2 755\n", stderr: "" };
  };
  const c = check({ assertions: [{ kind: "stdout-contains", text: "hunter2" }] });
  const outcome = await runLabCheck(c, { dataDirectory: "/d", workspaceId: "w", containerId: "c1" }, exec);
  assert.equal(outcome.kind, "failed");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.options?.login, false);
  assert.equal(seen[0]?.options?.timeoutMs, 10_000);
  assert.equal(seen[0]?.options?.containerId, "c1");

  const passing = await runLabCheck(check(), { dataDirectory: "/d" }, async () => ({ ok: true, exitCode: 0, stdout: "755\n", stderr: "" }));
  assert.deepEqual(passing, { kind: "passed" });

  const failedExec = await runLabCheck(check(), { dataDirectory: "/d" }, async () => ({ ok: false, exitCode: -1, stdout: "", stderr: "", error: "No active Docker or SSH connection." }));
  assert.equal(failedExec.kind, "error");

  const message = "With password authentication, commands run only while the SSH terminal is open. Open the terminal and log in. password=hunter2";
  const transport = await runLabCheck(check(), { dataDirectory: "/d" }, async () => ({ ok: false, exitCode: -1, stdout: "", stderr: "", error: message }));
  assert.equal(transport.kind, "error");
  assert.match((transport as { message: string }).message, /Open the terminal and log in/);
  assert.ok(!(transport as { message: string }).message.includes("hunter2"), "the message is redacted");
});

test("exit 126/127 means the target lacks a tool, not that the student failed", () => {
  const ss = check({ verificationCommand: "ss -ltn", assertions: [] });
  for (const stderr of ["sh: ss: not found\n", "bash: line 1: ss: command not found\n", "/bin/sh: 1: /usr/bin/ss: not found\n"]) {
    assert.deepEqual(evaluateLabCheck(ss, { exitCode: 127, stdout: "", stderr }), { kind: "unavailable", tool: "ss" }, stderr);
  }
  const docker = 'OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH';
  assert.deepEqual(evaluateLabCheck(ss, { exitCode: 126, stdout: "", stderr: docker }), { kind: "unavailable", tool: "sh" });
  assert.deepEqual(evaluateLabCheck(ss, { exitCode: 127, stdout: "", stderr: "weird" }), { kind: "unavailable", tool: null });
  assert.deepEqual(evaluateLabCheck(ss, { exitCode: 127, stdout: "", stderr: "sh: evil<x>: not found" }), { kind: "unavailable", tool: null });

  const expects127 = check({ verificationCommand: "which nmap", expectedExitCode: 127, assertions: [] });
  assert.equal(evaluateLabCheck(expects127, { exitCode: 127, stdout: "", stderr: "" }).kind, "passed");
  const expects0 = check({ verificationCommand: "which nmap", expectedExitCode: 0, assertions: [] });
  assert.equal(evaluateLabCheck(check({ expectedExitCode: 126, assertions: [] }), { exitCode: 127, stdout: "", stderr: "" }).kind, "unavailable");
  assert.equal(evaluateLabCheck(expects0, { exitCode: 1, stdout: "", stderr: "" }).kind, "failed");
});

test("pipelineCommands names each stage's command", () => {
  assert.deepEqual(pipelineCommands("ss -ltn | grep 8080"), ["ss", "grep"]);
  assert.deepEqual(pipelineCommands("'unbalanced"), []);
});

test("stdout-matches rejects quantified groups and backreferences", () => {
  for (const pattern of ["((a+))+$", "(a|a)*$", "(?:ab)+", "(a)?", "(x){2,}", "(a)\\1"]) {
    assert.equal(
      parseLabCheck({ ...base, assertions: [{ kind: "stdout-matches", pattern }] }),
      null,
      pattern,
    );
  }
});

test("stdout-matches accepts patterns without quantified groups", () => {
  for (const pattern of ["^ok$", "a+b*", "[()+*]+", "\\(a+\\)+", "(foo|bar)", "^(active|running)$"]) {
    assert.ok(parseLabCheck({ ...base, assertions: [{ kind: "stdout-matches", pattern }] }), pattern);
  }
});

test("runner bounds polynomial regex backtracking and still matches normal patterns", async () => {
  const run = (pattern: string, stdout: string) =>
    runLabCheck(check({ assertions: [{ kind: "stdout-matches", pattern }] }), { dataDirectory: "/d" }, async () => ({ ok: true, exitCode: 0, stdout, stderr: "" }));
  const started = performance.now();
  const hostile = await run("a*a*a*b", "a".repeat(12_000) + "!");
  assert.ok(performance.now() - started < 500);
  assert.equal(hostile.kind, "failed");
  assert.equal(hostile.kind === "failed" && hostile.reason, "assertion");
  assert.equal((await run("^listen \\d+", "listen 8080\n")).kind, "passed");
});
