/**
 * Disposable Docker sandboxes for lab scenarios. Every `docker run` argv is built from a fixed template and
 * re-checked by `validateSandboxArgs` right before it is spawned; all docker calls use argv arrays (execFile).
 */
import { execFile } from "node:child_process";
import { buildDockerEndpointArgs, DOCKER_CLI_NOT_FOUND } from "../core/connection-logic.ts";
import { getScenario, SANDBOX_IMAGES, type ScenarioId } from "../core/lab-scenarios.ts";
import { isSafeId } from "../core/safe-id.ts";
import { sanitizeChildEnv } from "./local-shell.ts";

export const SANDBOX_LIMITS = { memoryMb: 256, cpus: 1, pidsLimit: 128 } as const;
const MAX_MEMORY_MB = 512;
const MAX_CPUS = 1;
const MAX_PIDS = 128;

const LABEL_PLUGIN = "shelldesk.plugin=shelldesk";
const LABEL_WORKSPACE = "shelldesk.workspace=";
const LABEL_SCENARIO = "shelldesk.scenario=";
const NAME_PREFIX = "shelldesk-lab-";
const TMPFS = "/tmp:rw,noexec,nosuid,size=16m";
const COMMAND = ["tail", "-f", "/dev/null"] as const;
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;

const INFO_TIMEOUT_MS = 8_000;
const RUN_TIMEOUT_MS = 120_000; // first run may pull the image
const SETUP_TIMEOUT_MS = 30_000;
const CLEANUP_TIMEOUT_MS = 20_000;

export type SandboxArgv = { kind: "ok"; args: string[] } | { kind: "rejected"; reason: string };
export type SandboxValidation = { kind: "ok" } | { kind: "rejected"; reason: string };

export function sandboxContainerName(workspaceId: string): string | null {
  return isSafeId(workspaceId) ? `${NAME_PREFIX}${workspaceId}` : null;
}

export function buildSandboxRunArgs(input: { workspaceId: string; scenarioId: string }): SandboxArgv {
  const name = sandboxContainerName(input.workspaceId);
  if (!name) return { kind: "rejected", reason: "unsafe workspace id" };
  const scenario = getScenario(input.scenarioId);
  if (!scenario) return { kind: "rejected", reason: "unknown scenario" };
  const { memoryMb, cpus, pidsLimit } = SANDBOX_LIMITS;
  return {
    kind: "ok",
    args: [
      "run", "-d", "--init", "--pull=missing",
      "--name", name, "--hostname", "lab",
      "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--memory", `${memoryMb}m`, "--memory-swap", `${memoryMb}m`, "--cpus", String(cpus), "--pids-limit", String(pidsLimit),
      "--tmpfs", TMPFS,
      "--label", LABEL_PLUGIN, "--label", `${LABEL_WORKSPACE}${input.workspaceId}`, "--label", `${LABEL_SCENARIO}${scenario.id}`,
      scenario.image, ...COMMAND,
    ],
  };
}

/** Flags that are never allowed, with the reason reported. Anything not in ALLOWED is rejected too. */
const FORBIDDEN: Record<string, string> = {
  "--privileged": "privileged mode",
  "-v": "host mounts", "--volume": "host mounts", "--mount": "host mounts", "--volumes-from": "host mounts",
  "--device": "host devices", "--device-cgroup-rule": "host devices", "--gpus": "host devices",
  "--cap-add": "added capabilities",
  "--pid": "host namespaces", "--ipc": "host namespaces", "--uts": "host namespaces", "--userns": "host namespaces", "--cgroupns": "host namespaces",
  "-p": "published ports", "-P": "published ports", "--publish": "published ports", "--publish-all": "published ports", "--expose": "published ports",
  "-e": "environment", "--env": "environment", "--env-file": "environment",
  "-u": "user override", "--user": "user override", "--entrypoint": "entrypoint override",
  "--sysctl": "kernel tuning", "--ulimit": "kernel tuning", "--oom-kill-disable": "kernel tuning", "--cgroup-parent": "kernel tuning",
  "--add-host": "name resolution", "--dns": "name resolution", "--dns-option": "name resolution", "--dns-search": "name resolution",
  "--restart": "restart policy", "--rm": "auto-removal",
};

const BOOLEAN_FLAGS = new Set(["-d", "--init"]);
const VALUE_FLAGS = new Set([
  "--pull", "--name", "--hostname", "--network", "--net", "--cap-drop", "--security-opt",
  "--memory", "--memory-swap", "--cpus", "--pids-limit", "--tmpfs", "--label",
]);

function flagName(token: string): string {
  if (token.startsWith("--")) return token.split("=", 1)[0] ?? token;
  return token.slice(0, 2);
}

function memoryOk(value: string): boolean {
  const match = /^([1-9][0-9]{0,3})m$/.exec(value);
  return match !== null && Number(match[1]) <= MAX_MEMORY_MB;
}

function valueProblem(flag: string, value: string): string | null {
  switch (flag) {
    case "--pull":
      return value === "missing" ? null : "pull policy";
    case "--name":
      return value.startsWith(NAME_PREFIX) && isSafeId(value.slice(NAME_PREFIX.length)) ? null : "container name";
    case "--hostname":
      return value === "lab" ? null : "hostname";
    case "--network":
    case "--net":
      return value === "none" ? null : "network must be none";
    case "--cap-drop":
      return value === "ALL" ? null : "cap-drop must be ALL";
    case "--security-opt":
      return value === "no-new-privileges" ? null : "security-opt must be no-new-privileges";
    case "--memory":
    case "--memory-swap":
      return memoryOk(value) ? null : "memory limit";
    case "--cpus": {
      const cpus = Number(value);
      return /^[0-9.]+$/.test(value) && cpus > 0 && cpus <= MAX_CPUS ? null : "cpu limit";
    }
    case "--pids-limit": {
      const pids = Number(value);
      return /^[1-9][0-9]*$/.test(value) && pids <= MAX_PIDS ? null : "pids limit";
    }
    case "--tmpfs":
      return value === TMPFS ? null : "tmpfs";
    case "--label":
      return value === LABEL_PLUGIN || value.startsWith(LABEL_WORKSPACE) || value.startsWith(LABEL_SCENARIO) ? null : "label";
    default:
      return "unknown flag";
  }
}

/** Fail-closed check of a full `docker run` argv (without endpoint flags). */
export function validateSandboxArgs(args: readonly string[]): SandboxValidation {
  const reject = (reason: string): SandboxValidation => ({ kind: "rejected", reason });
  if (args[0] !== "run") return reject("not a docker run");
  if (args.some((arg) => arg.includes("docker.sock"))) return reject("docker socket");

  const seen = new Map<string, string[]>();
  let index = 1;
  while (index < args.length && args[index]?.startsWith("-")) {
    const token = args[index] ?? "";
    const flag = flagName(token);
    const forbidden = FORBIDDEN[flag];
    if (forbidden !== undefined) return reject(`${flag}: ${forbidden}`);
    let value = "";
    if (BOOLEAN_FLAGS.has(token)) {
      index += 1;
    } else if (VALUE_FLAGS.has(flag)) {
      const inline = token.startsWith(`${flag}=`);
      value = inline ? token.slice(flag.length + 1) : (args[index + 1] ?? "");
      index += inline ? 1 : 2;
      const problem = valueProblem(flag, value);
      if (problem) return reject(`${flag}: ${problem}`);
    } else {
      return reject(`unknown flag ${token}`);
    }
    const key = flag === "--net" ? "--network" : flag;
    seen.set(key, [...(seen.get(key) ?? []), value]);
  }

  for (const required of ["-d", "--name", "--network", "--cap-drop", "--security-opt", "--memory", "--memory-swap", "--cpus", "--pids-limit"]) {
    if (!seen.has(required)) return reject(`missing ${required}`);
  }
  for (const [flag, values] of seen) {
    if (flag !== "--label" && values.length > 1) return reject(`repeated ${flag}`);
  }
  const labels = seen.get("--label") ?? [];
  const workspace = labels.filter((label) => label.startsWith(LABEL_WORKSPACE)).map((label) => label.slice(LABEL_WORKSPACE.length));
  const scenario = labels.filter((label) => label.startsWith(LABEL_SCENARIO)).map((label) => label.slice(LABEL_SCENARIO.length));
  if (labels.length !== 3 || !labels.includes(LABEL_PLUGIN) || workspace.length !== 1 || scenario.length !== 1) return reject("labels");
  const workspaceId = workspace[0] ?? "";
  if (!isSafeId(workspaceId)) return reject("unsafe workspace id");
  if (seen.get("--name")?.[0] !== `${NAME_PREFIX}${workspaceId}`) return reject("name does not match workspace");
  const entry = getScenario(scenario[0] ?? "");
  if (!entry) return reject("unknown scenario");

  const image = args[index];
  if (!SANDBOX_IMAGES.some((allowed) => allowed === image) || image !== entry.image) return reject("image not allowlisted");
  const command = args.slice(index + 1);
  if (command.length !== COMMAND.length || command.some((part, i) => part !== COMMAND[i])) return reject("unexpected command");
  return { kind: "ok" };
}

// Runtime lifecycle -----------------------------------------------------------------------------------------------

export interface DockerExecResult {
  /** Process exit code; -1 when docker could not be started or timed out (see `error`). */
  code: number;
  stdout: string;
  stderr: string;
  error?: string;
}
export type DockerExec = (args: readonly string[], options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<DockerExecResult>;

/** Real runner: `execFile("docker", [...endpoint, ...args])` on the default daemon (labs stay local). */
export function createDockerExec(env: NodeJS.ProcessEnv = process.env): DockerExec {
  return (args, options = {}) =>
    new Promise((resolve) => {
      let endpoint: string[];
      try {
        endpoint = buildDockerEndpointArgs({}, env);
      } catch (error) {
        resolve({ code: -1, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) });
        return;
      }
      execFile(
        "docker",
        [...endpoint, ...args],
        { env: sanitizeChildEnv(env), timeout: options.timeoutMs ?? CLEANUP_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true, signal: options.signal },
        (error, stdout, stderr) => {
          if (!error) return resolve({ code: 0, stdout, stderr });
          const code = typeof error.code === "number" ? error.code : -1;
          const message = error.code === "ENOENT" ? DOCKER_CLI_NOT_FOUND : error.killed ? "docker timed out" : error.message;
          resolve({ code, stdout, stderr, ...(code === -1 ? { error: message } : {}) });
        },
      );
    });
}

function failure(result: DockerExecResult): string {
  return result.error ?? (result.stderr.trim() || `docker exited with code ${result.code}`);
}

export type DockerAvailability = { kind: "available" } | { kind: "unavailable"; reason: string };

export async function isDockerAvailable(exec: DockerExec, signal?: AbortSignal): Promise<DockerAvailability> {
  const result = await exec(["info", "--format", "{{.ServerVersion}}"], { timeoutMs: INFO_TIMEOUT_MS, signal });
  return result.code === 0 ? { kind: "available" } : { kind: "unavailable", reason: failure(result) };
}

export type LabStartResult =
  | { kind: "running"; workspaceId: string; scenarioId: ScenarioId; containerName: string }
  | { kind: "unavailable"; reason: string }
  | { kind: "error"; message: string };
export type LabCleanupResult = { kind: "ok"; removed: number } | { kind: "error"; message: string };

async function removeByLabel(exec: DockerExec, filters: string[]): Promise<LabCleanupResult> {
  const listed = await exec(["ps", "-aq", ...filters.flatMap((label) => ["--filter", `label=${label}`])], { timeoutMs: CLEANUP_TIMEOUT_MS });
  if (listed.code !== 0) return { kind: "error", message: failure(listed) };
  const ids = listed.stdout.split("\n").map((line) => line.trim()).filter((id) => CONTAINER_ID.test(id));
  if (ids.length === 0) return { kind: "ok", removed: 0 };
  const removed = await exec(["rm", "-f", ...ids], { timeoutMs: CLEANUP_TIMEOUT_MS });
  return removed.code === 0 ? { kind: "ok", removed: ids.length } : { kind: "error", message: failure(removed) };
}

export function cleanupAllLabs(exec: DockerExec): Promise<LabCleanupResult> {
  return removeByLabel(exec, [LABEL_PLUGIN]);
}

export async function cleanupWorkspaceLabs(exec: DockerExec, workspaceId: string): Promise<LabCleanupResult> {
  if (!isSafeId(workspaceId)) return { kind: "error", message: "unsafe workspace id" };
  return removeByLabel(exec, [LABEL_PLUGIN, `${LABEL_WORKSPACE}${workspaceId}`]);
}

/** Removes the workspace's sandbox by its deterministic name. A missing container counts as removed. */
export async function destroyLab(exec: DockerExec, workspaceId: string): Promise<{ kind: "ok" } | { kind: "error"; message: string }> {
  const name = sandboxContainerName(workspaceId);
  if (!name) return { kind: "error", message: "unsafe workspace id" };
  const result = await exec(["rm", "-f", name], { timeoutMs: CLEANUP_TIMEOUT_MS });
  if (result.code === 0 || /no such container/i.test(result.stderr)) return { kind: "ok" };
  return { kind: "error", message: failure(result) };
}

/** One sandbox per workspace: sweeps any previous one (also stale ones from a crashed backend), then runs and sets up. */
export async function startLab(
  exec: DockerExec,
  input: { workspaceId: string; scenarioId: string },
  signal?: AbortSignal,
): Promise<LabStartResult> {
  const built = buildSandboxRunArgs(input);
  const scenario = getScenario(input.scenarioId);
  if (built.kind === "rejected" || !scenario) return { kind: "error", message: built.kind === "rejected" ? built.reason : "unknown scenario" };
  const checked = validateSandboxArgs(built.args);
  if (checked.kind === "rejected") return { kind: "error", message: checked.reason };
  const name = `${NAME_PREFIX}${input.workspaceId}`;

  const availability = await isDockerAvailable(exec, signal);
  if (availability.kind === "unavailable") return availability;
  const swept = await cleanupWorkspaceLabs(exec, input.workspaceId);
  if (swept.kind === "error") return { kind: "error", message: swept.message };

  const run = await exec(built.args, { timeoutMs: RUN_TIMEOUT_MS, signal });
  if (run.code !== 0) return { kind: "error", message: failure(run) };
  const setup = await exec(["exec", name, "sh", "-c", scenario.setupScript], { timeoutMs: SETUP_TIMEOUT_MS, signal });
  if (setup.code !== 0) {
    await destroyLab(exec, input.workspaceId);
    return { kind: "error", message: `scenario setup failed: ${failure(setup)}` };
  }
  return { kind: "running", workspaceId: input.workspaceId, scenarioId: scenario.id, containerName: name };
}

export async function resetLab(
  exec: DockerExec,
  input: { workspaceId: string; scenarioId: string },
  signal?: AbortSignal,
): Promise<LabStartResult> {
  const destroyed = await destroyLab(exec, input.workspaceId);
  if (destroyed.kind === "error") return { kind: "error", message: destroyed.message };
  return startLab(exec, input, signal);
}
