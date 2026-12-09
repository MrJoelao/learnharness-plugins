import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSandboxRunArgs,
  cleanupAllLabs,
  cleanupWorkspaceLabs,
  destroyLab,
  type DockerExec,
  type DockerExecResult,
  isDockerAvailable,
  resetLab,
  sandboxContainerName,
  startLab,
  validateSandboxArgs,
} from "../src/backend/lab-sandbox.ts";
import { DOCKER_CLI_NOT_FOUND } from "../src/core/connection-logic.ts";
import { getScenario, LAB_SCENARIOS } from "../src/core/lab-scenarios.ts";

function runArgs(workspaceId = "ws-1", scenarioId: string = "wrong-permission"): string[] {
  const built = buildSandboxRunArgs({ workspaceId, scenarioId });
  assert.equal(built.kind, "ok");
  return built.kind === "ok" ? built.args : [];
}

/** Inserts `extra` right after `run -d`, where any option is syntactically valid for docker. */
function withFlags(...extra: string[]): string[] {
  const args = runArgs();
  return [...args.slice(0, 2), ...extra, ...args.slice(2)];
}

function without(flag: string): string[] {
  const args = runArgs();
  const index = args.findIndex((arg) => arg === flag || arg.startsWith(`${flag}=`));
  assert.ok(index >= 0, `builder emits ${flag}`);
  return args.filter((_, i) => i !== index && !(i === index + 1 && !args[index]?.includes("=")));
}

test("every scenario builds a hardened argv that validates", () => {
  for (const scenario of LAB_SCENARIOS) {
    const args = runArgs("ws-1", scenario.id);
    assert.deepEqual(validateSandboxArgs(args), { kind: "ok" });
    assert.deepEqual(args.slice(0, 2), ["run", "-d"]);
    for (const flag of ["--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges"]) assert.ok(args.includes(flag), flag);
    for (const flag of ["--memory", "--memory-swap", "--cpus", "--pids-limit"]) assert.ok(args.includes(flag), flag);
    assert.ok(args.includes("shelldesk.plugin=shelldesk"));
    assert.ok(args.includes("shelldesk.workspace=ws-1"));
    assert.ok(args.includes(`shelldesk.scenario=${scenario.id}`));
    assert.equal(args[args.indexOf("--name") + 1], "shelldesk-lab-ws-1");
    assert.deepEqual(args.slice(-4), [scenario.image, "tail", "-f", "/dev/null"]);
  }
});

test("the argv is deterministic for the same input", () => {
  assert.deepEqual(runArgs("ws-1", "service-port"), runArgs("ws-1", "service-port"));
});

test("unsafe workspace ids and unknown scenarios are rejected by the builder", () => {
  for (const workspaceId of ["", "../x", "a b", "ws;rm", "x".repeat(129), "ws\n"]) {
    assert.equal(buildSandboxRunArgs({ workspaceId, scenarioId: "wrong-permission" }).kind, "rejected", JSON.stringify(workspaceId));
    assert.equal(sandboxContainerName(workspaceId), null);
  }
  assert.equal(buildSandboxRunArgs({ workspaceId: "ws", scenarioId: "nope" }).kind, "rejected");
});

const FORBIDDEN: ReadonlyArray<readonly [string, string[]]> = [
  ["-v /:/host", withFlags("-v", "/:/host")],
  ["-v/:/host", withFlags("-v/:/host")],
  ["docker.sock volume", withFlags("-v", "/var/run/docker.sock:/var/run/docker.sock")],
  ["--volume=", withFlags("--volume=/etc:/etc")],
  ["--mount", withFlags("--mount", "type=bind,src=/,dst=/host")],
  ["--volumes-from", withFlags("--volumes-from", "other")],
  ["--privileged", withFlags("--privileged")],
  ["--net=host", withFlags("--net=host")],
  ["--network host", withFlags("--network", "host")],
  ["--network=bridge", withFlags("--network=bridge")],
  ["--pid=host", withFlags("--pid=host")],
  ["--ipc host", withFlags("--ipc", "host")],
  ["--uts=host", withFlags("--uts=host")],
  ["--userns=host", withFlags("--userns=host")],
  ["--cap-add=SYS_ADMIN", withFlags("--cap-add=SYS_ADMIN")],
  ["--cap-add NET_ADMIN", withFlags("--cap-add", "NET_ADMIN")],
  ["--device", withFlags("--device", "/dev/sda")],
  ["-p", withFlags("-p", "8080:8080")],
  ["--publish=", withFlags("--publish=80:80")],
  ["-P", withFlags("-P")],
  ["seccomp unconfined", withFlags("--security-opt", "seccomp=unconfined")],
  ["apparmor=unconfined", withFlags("--security-opt=apparmor=unconfined")],
  ["-e", withFlags("-e", "X=1")],
  ["--entrypoint", withFlags("--entrypoint", "sh")],
  ["--user", withFlags("--user", "0")],
  ["unknown flag", withFlags("--foo")],
  ["combined short flags", withFlags("-dit")],
  ["image not allowlisted", runArgs().map((arg) => (arg === "alpine:3.20" ? "ubuntu:latest" : arg))],
  ["missing --memory", without("--memory")],
  ["missing --cpus", without("--cpus")],
  ["missing --pids-limit", without("--pids-limit")],
  ["missing --cap-drop", without("--cap-drop=ALL")],
  ["missing --network", without("--network=none")],
  ["missing no-new-privileges", without("--security-opt=no-new-privileges")],
  ["--memory too large", runArgs().map((arg) => (arg === "256m" ? "8g" : arg))],
  ["--pids-limit unlimited", runArgs().map((arg, i, all) => (all[i - 1] === "--pids-limit" ? "-1" : arg))],
  ["missing plugin label", runArgs().map((arg) => (arg === "shelldesk.plugin=shelldesk" ? "shelldesk.plugin=other" : arg))],
  ["wrong name", runArgs().map((arg) => (arg === "shelldesk-lab-ws-1" ? "evil" : arg))],
  ["name and workspace label disagree", runArgs().map((arg) => (arg === "shelldesk.workspace=ws-1" ? "shelldesk.workspace=ws-2" : arg))],
  ["different command", [...runArgs().slice(0, -3), "sh", "-c", "id"]],
  ["not a run", ["exec", ...runArgs().slice(1)]],
];

for (const [label, args] of FORBIDDEN) {
  test(`validator rejects ${label}`, () => {
    const result = validateSandboxArgs(args);
    assert.equal(result.kind, "rejected", JSON.stringify(args));
  });
}

interface Call {
  args: readonly string[];
}

function fakeExec(respond: (args: readonly string[]) => DockerExecResult): { exec: DockerExec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: DockerExec = async (args) => {
    calls.push({ args: [...args] });
    return respond(args);
  };
  return { exec, calls };
}

const OK: DockerExecResult = { code: 0, stdout: "", stderr: "" };
const ID_A = "a".repeat(64);
const ID_B = "0123456789ab";

function healthyDocker(psOutput = ""): (args: readonly string[]) => DockerExecResult {
  return (args) => {
    if (args[0] === "info") return { code: 0, stdout: "29.0.0\n", stderr: "" };
    if (args[0] === "ps") return { code: 0, stdout: psOutput, stderr: "" };
    if (args[0] === "run") return { code: 0, stdout: `${ID_A}\n`, stderr: "" };
    return OK;
  };
}

test("isDockerAvailable reports available, a missing CLI and a stopped daemon", async () => {
  assert.deepEqual(await isDockerAvailable(fakeExec(healthyDocker()).exec), { kind: "available" });
  const missing = await isDockerAvailable(fakeExec(() => ({ code: -1, stdout: "", stderr: "", error: DOCKER_CLI_NOT_FOUND })).exec);
  assert.deepEqual(missing, { kind: "unavailable", reason: DOCKER_CLI_NOT_FOUND });
  const down = await isDockerAvailable(fakeExec(() => ({ code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon\n" })).exec);
  assert.equal(down.kind, "unavailable");
});

test("startLab sweeps the workspace, runs the validated argv, then the scenario setup", async () => {
  const { exec, calls } = fakeExec(healthyDocker(`${ID_B}\n`));
  const result = await startLab(exec, { workspaceId: "ws-1", scenarioId: "service-port" });
  assert.deepEqual(result, { kind: "running", workspaceId: "ws-1", scenarioId: "service-port", containerName: "shelldesk-lab-ws-1" });
  const scenario = getScenario("service-port");
  assert.ok(scenario);
  assert.deepEqual(
    calls.map((call) => call.args),
    [
      ["info", "--format", "{{.ServerVersion}}"],
      ["ps", "-aq", "--filter", "label=shelldesk.plugin=shelldesk", "--filter", "label=shelldesk.workspace=ws-1"],
      ["rm", "-f", ID_B],
      runArgs("ws-1", "service-port"),
      ["exec", "shelldesk-lab-ws-1", "sh", "-c", scenario.setupScript],
    ],
  );
});

test("startLab degrades without docker and issues nothing else", async () => {
  const { exec, calls } = fakeExec(() => ({ code: -1, stdout: "", stderr: "", error: DOCKER_CLI_NOT_FOUND }));
  assert.deepEqual(await startLab(exec, { workspaceId: "ws-1", scenarioId: "wrong-permission" }), {
    kind: "unavailable",
    reason: DOCKER_CLI_NOT_FOUND,
  });
  assert.equal(calls.length, 1);
});

test("startLab rejects bad input before touching docker", async () => {
  const { exec, calls } = fakeExec(healthyDocker());
  assert.equal((await startLab(exec, { workspaceId: "../x", scenarioId: "wrong-permission" })).kind, "error");
  assert.equal((await startLab(exec, { workspaceId: "ws", scenarioId: "nope" })).kind, "error");
  assert.equal(calls.length, 0);
});

test("a failed setup destroys the half-built container", async () => {
  const base = healthyDocker();
  const { exec, calls } = fakeExec((args) => (args[0] === "exec" ? { code: 1, stdout: "", stderr: "boom" } : base(args)));
  const result = await startLab(exec, { workspaceId: "ws-1", scenarioId: "wrong-permission" });
  assert.equal(result.kind, "error");
  assert.deepEqual(calls.at(-1)?.args, ["rm", "-f", "shelldesk-lab-ws-1"]);
});

test("resetLab destroys then starts the same scenario", async () => {
  const { exec, calls } = fakeExec(healthyDocker());
  const result = await resetLab(exec, { workspaceId: "ws-1", scenarioId: "hostname-resolution" });
  assert.equal(result.kind, "running");
  assert.deepEqual(calls[0]?.args, ["rm", "-f", "shelldesk-lab-ws-1"]);
  assert.ok(calls.some((call) => call.args[0] === "run"));
});

test("destroyLab removes the workspace container and is idempotent", async () => {
  const { exec, calls } = fakeExec(() => ({ code: 1, stdout: "", stderr: "Error response from daemon: No such container: shelldesk-lab-ws-1" }));
  assert.deepEqual(await destroyLab(exec, "ws-1"), { kind: "ok" });
  assert.deepEqual(calls.map((call) => call.args), [["rm", "-f", "shelldesk-lab-ws-1"]]);
  assert.equal((await destroyLab(exec, "../x")).kind, "error");
  assert.equal(calls.length, 1);
});

test("cleanup filters by label and removes only well-formed ids", async () => {
  const { exec, calls } = fakeExec(healthyDocker(`${ID_A}\n-rf\n${ID_B}\nnot-an-id\n`));
  assert.deepEqual(await cleanupAllLabs(exec), { kind: "ok", removed: 2 });
  assert.deepEqual(calls.map((call) => call.args), [
    ["ps", "-aq", "--filter", "label=shelldesk.plugin=shelldesk"],
    ["rm", "-f", ID_A, ID_B],
  ]);
});

test("cleanup with nothing to remove issues no rm, and a bad workspace id issues nothing", async () => {
  const { exec, calls } = fakeExec(healthyDocker(""));
  assert.deepEqual(await cleanupWorkspaceLabs(exec, "ws-1"), { kind: "ok", removed: 0 });
  assert.equal(calls.length, 1);
  assert.equal((await cleanupWorkspaceLabs(exec, "ws 1")).kind, "error");
  assert.equal(calls.length, 1);
});

test("cleanup degrades when docker is missing", async () => {
  const { exec } = fakeExec(() => ({ code: -1, stdout: "", stderr: "", error: DOCKER_CLI_NOT_FOUND }));
  assert.deepEqual(await cleanupAllLabs(exec), { kind: "error", message: DOCKER_CLI_NOT_FOUND });
});
