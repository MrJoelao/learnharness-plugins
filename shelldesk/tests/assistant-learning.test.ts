import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginAgentDefinition, PluginAgentSnapshot, PluginBackendContext } from "learnharness-plugin-api";
import { registerAssistantHandlers } from "../src/backend/assistant-manager.ts";
import { resetActiveConnectionsForTest, setActiveConnection } from "../src/backend/connection-manager.ts";
import type { AssistantWorkers } from "../src/backend/assistant-workers.ts";
import type { TargetExec } from "../src/backend/lab-check-runner.ts";
import { readProfile } from "../src/backend/learning-store.ts";
import { registerLearningHandlers, type LearningService } from "../src/backend/learning-manager.ts";
import { allowedAssistantToolNames, type AssistantPermissionMode } from "../src/core/assistant-settings.ts";
import type { LabCheck, LabCheckOutcome } from "../src/core/lab-checks.ts";
import type { LearnerProfile } from "../src/core/learner-profile.ts";
import type { WorkerSpec } from "../src/core/worker-spec.ts";

type Handler = (input: unknown) => Promise<unknown> | unknown;
interface ToolResult { content: Array<{ text: string }>; isError?: boolean }
interface ExecutableTool { name: string; kind?: string; execute(id: string, args: unknown, signal: AbortSignal): Promise<ToolResult> }

const MODES: AssistantPermissionMode[] = ["read_only", "confirm_commands", "autonomous"];

const check: LabCheck = {
  id: "perm-check",
  title: "Script eseguibile",
  objective: "Rendi eseguibile run.sh",
  hint: "Guarda i permessi del file.",
  verificationCommand: "test -x /home/lab/run.sh",
  expectedExitCode: 0,
  assertions: [],
};

async function profileOf(dataDirectory: string, workspaceId: string): Promise<LearnerProfile> {
  const read = await readProfile(dataDirectory, workspaceId, new Date().toISOString());
  assert.ok(read.ok);
  return read.value;
}

function noWorkers(result: unknown = undefined): Pick<AssistantWorkers, "runSpec"> & { calls: WorkerSpec[] } {
  const calls: WorkerSpec[] = [];
  return { calls, runSpec: async (spec) => { calls.push(spec); return result; } };
}

function fakeExec(exitCode: number) {
  const commands: string[] = [];
  const exec: TargetExec = async (_dir, command) => {
    commands.push(command);
    return { ok: exitCode === 0, exitCode, stdout: "", stderr: "" };
  };
  return { exec, commands };
}

async function learningSetup(options: { workers?: Pick<AssistantWorkers, "runSpec">; exec?: TargetExec; learning?: unknown; debounceMs?: number } = {}) {
  const dataDirectory = await mkdtemp(join(tmpdir(), "shelldesk-learn-"));
  const handlers = new Map<string, Handler>();
  const events: Array<{ topic: string; data: unknown }> = [];
  const ctx = {
    dataDirectory,
    handle: (name: string, fn: Handler) => { handlers.set(name, fn); return () => handlers.delete(name); },
    events: { emit: (topic: string, data: unknown) => events.push({ topic, data }) },
    learning: options.learning,
  } as unknown as PluginBackendContext;
  const service = registerLearningHandlers(ctx, {
    workers: options.workers ?? noWorkers(),
    exec: options.exec ?? fakeExec(0).exec,
    debounceMs: options.debounceMs ?? 0,
  });
  const call = (name: string, input?: unknown) => {
    const handler = handlers.get(name);
    assert.ok(handler, `${name} is registered`);
    return handler(input) as Promise<Record<string, unknown>>;
  };
  return { dataDirectory, service, call, events, handlers };
}

async function assistantSetup(learning: Pick<LearningService, "runCheck">, synthesizeEnvironment: AssistantWorkers["synthesizeEnvironment"] = async () => null) {
  const dataDirectory = await mkdtemp(join(tmpdir(), "shelldesk-ai-learn-"));
  const handlers = new Map<string, Handler>();
  const definitions = new Map<string, PluginAgentDefinition>();
  const sessions = new Map<string, PluginAgentSnapshot>();
  const answers: string[] = [];
  let counter = 0;
  const ctx = {
    dataDirectory,
    signal: new AbortController().signal,
    handle: (name: string, fn: Handler) => { handlers.set(name, fn); return () => handlers.delete(name); },
    events: { emit() {} },
    web: { status: () => ({ available: false }) },
    inference: { catalog: async () => ({ models: [{ provider: "p", id: "m" }], defaults: undefined }) },
    agents: {
      register(def: PluginAgentDefinition) { definitions.set(def.id, def); return () => definitions.delete(def.id); },
      create(definitionId: string) {
        const snap = { id: `s${++counter}`, definitionId, status: "idle", pending: [], messages: [] } as unknown as PluginAgentSnapshot;
        sessions.set(snap.id, snap);
        return snap;
      },
      get(id: string) { const snap = sessions.get(id); if (!snap) throw new Error("unknown"); return snap; },
      async send(id: string) { return sessions.get(id)!; },
      async answer(id: string, _toolCallId: string, text: string) { answers.push(text); return sessions.get(id)!; },
      subscribe: () => () => {},
      abort() {},
    },
  } as unknown as PluginBackendContext;
  registerAssistantHandlers(ctx, { workers: { summarizeLog: async () => null, synthesizeEnvironment }, learning });
  const call = (name: string, input?: unknown) => handlers.get(name)!(input) as Promise<Record<string, unknown>>;
  const init = async () => ((await call("ai-agent-init", {})) as { snapshot: { sessionId: string } }).snapshot.sessionId;
  const send = (sessionId: string) =>
    call("ai-agent-send", { sessionId, requestId: `r${++counter}`, userMessage: "hi", model: { provider: "p", id: "m" }, workspaceId: "wsA" });
  const definitionOf = (sessionId: string) => definitions.get(sessions.get(sessionId)!.definitionId)!;
  const tool = (sessionId: string, name: string) => definitionOf(sessionId).tools?.find((t) => t.name === name) as ExecutableTool | undefined;
  const setPending = (sessionId: string, pending: unknown[]) => { (sessions.get(sessionId) as { pending: unknown[] }).pending = pending; };
  return { call, init, send, tool, setPending, answers };
}

function spyLearning(outcome: LabCheckOutcome = { kind: "passed" }) {
  const runs: Array<{ check: LabCheck; workspaceId: string }> = [];
  const learning: Pick<LearningService, "runCheck"> = {
    runCheck: async (c, target) => { runs.push({ check: c, workspaceId: target.workspaceId }); return outcome; },
  };
  return { learning, runs };
}

test("lab check tools are allowed in every permission mode", () => {
  for (const mode of MODES) {
    const names = allowedAssistantToolNames(mode);
    assert.ok(names.includes("propose_lab_check"), mode);
    assert.ok(names.includes("verify_lab_check"), mode);
  }
});

test("every mode registers propose_lab_check (server) and verify_lab_check (input approval card)", async () => {
  for (const mode of MODES) {
    const s = await assistantSetup(spyLearning().learning);
    await s.call("assistant-save-context-settings", { includePdf: true, includeTerminal: false, permissionMode: mode, pedagogicalMode: "socratic", systemPrompt: "x" });
    const id = await s.init();
    await s.send(id);
    assert.equal(s.tool(id, "propose_lab_check")?.kind ?? "server", "server", mode);
    assert.equal(s.tool(id, "verify_lab_check")?.kind, "input", mode);
  }
});

test("propose_lab_check rejects a non read-only command and never stores it", async () => {
  const spy = spyLearning();
  const s = await assistantSetup(spy.learning);
  const id = await s.init();
  await s.send(id);
  const result = await s.tool(id, "propose_lab_check")!.execute("c1", { ...check, verificationCommand: "rm -rf /home/lab" }, new AbortController().signal);
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /read-only/);
  const listed = await s.call("lab-check-list", { sessionId: id });
  assert.deepEqual(listed.checks, []);
  s.setPending(id, [{ toolCallId: "v1", toolName: "verify_lab_check", input: { checkId: check.id } }]);
  await s.call("ai-agent-answer", { sessionId: id, toolCallId: "v1", requestId: "r", approved: true, workspaceId: "wsA" });
  assert.deepEqual(spy.runs, [], "an unknown or rejected check is never run");
  assert.match(s.answers[0]!, /Unknown lab check/);
});

test("approved verify_lab_check runs the proposed check through the learning service and answers with the outcome", async () => {
  const spy = spyLearning({ kind: "failed", reason: "exit-code", hint: "Guarda i permessi del file.", observedExitCode: 1 });
  const s = await assistantSetup(spy.learning);
  const id = await s.init();
  await s.send(id);
  const proposed = await s.tool(id, "propose_lab_check")!.execute("c1", check, new AbortController().signal);
  assert.notEqual(proposed.isError, true);
  assert.deepEqual(((await s.call("lab-check-list", { sessionId: id })).checks as LabCheck[]).map((c) => c.id), [check.id]);

  s.setPending(id, [{ toolCallId: "v1", toolName: "verify_lab_check", input: { checkId: check.id } }]);
  const answered = await s.call("ai-agent-answer", { sessionId: id, toolCallId: "v1", requestId: "r", approved: true });
  assert.equal(answered.ok, true);
  assert.deepEqual(spy.runs.map((r) => [r.check.id, r.workspaceId]), [[check.id, "wsA"]]);
  assert.match(s.answers[0]!, /did not pass yet\. Hint for the student: Guarda i permessi/);
  assert.doesNotMatch(s.answers[0]!, /test -x/);
});

test("declined verify_lab_check runs nothing; an unknown pending tool is refused", async () => {
  const spy = spyLearning();
  const s = await assistantSetup(spy.learning);
  const id = await s.init();
  await s.send(id);
  await s.tool(id, "propose_lab_check")!.execute("c1", check, new AbortController().signal);
  s.setPending(id, [{ toolCallId: "v1", toolName: "verify_lab_check", input: { checkId: check.id } }]);
  await s.call("ai-agent-answer", { sessionId: id, toolCallId: "v1", requestId: "r", approved: false });
  assert.deepEqual(spy.runs, []);
  assert.match(s.answers[0]!, /declined/);

  s.setPending(id, [{ toolCallId: "x1", toolName: "mystery", input: { command: "true" } }]);
  const refused = await s.call("ai-agent-answer", { sessionId: id, toolCallId: "x1", requestId: "r2", approved: true, workspaceId: "wsA" });
  assert.equal(refused.ok, false);
  assert.equal(s.answers.length, 1);
});

test("lab-check-run never executes a rejected command", async () => {
  const target = fakeExec(0);
  const s = await learningSetup({ exec: target.exec });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check: { ...check, verificationCommand: "chmod +x /home/lab/run.sh" } });
  assert.equal(result.ok, true);
  assert.equal((result.outcome as LabCheckOutcome).kind, "rejected");
  assert.deepEqual(target.commands, []);
});

test("an unavailable tool is neither recorded in the profile nor scheduled as a profile update", async () => {
  const workers = noWorkers(undefined);
  const exec: TargetExec = async () => ({ ok: false, exitCode: 127, stdout: "", stderr: "sh: ss: not found" });
  const s = await learningSetup({ workers, exec });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check: { ...check, verificationCommand: "ss -ltn" } });
  assert.deepEqual(result.outcome, { kind: "unavailable", tool: "ss" });
  await s.service.flushProfile("wsA");
  assert.equal(workers.calls.length, 0, "no profile update was scheduled");
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.labChecks, []);
  assert.ok(s.events.some((e) => e.topic === "lab-check-result"), "the card still gets the outcome");
});

test("a target execution error carries its message and is not recorded in the profile", async () => {
  const workers = noWorkers(undefined);
  const error = "With password authentication, commands run only while the SSH terminal of this connection is open and logged in. Open the terminal and log in, or use an SSH key or ssh-agent.";
  const exec: TargetExec = async () => ({ ok: false, exitCode: -1, stdout: "", stderr: "me@host: Permission denied (publickey,password).", error });
  const s = await learningSetup({ workers, exec });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check });
  assert.deepEqual(result.outcome, { kind: "error", message: error });
  await s.service.flushProfile("wsA");
  assert.equal(workers.calls.length, 0, "no profile update was scheduled");
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.labChecks, []);
});

/** A local profile whose "shell" prints a fixed probe answer, so the snapshot does not depend on the host's tools. */
async function fakeProbeConnection(tools: string) {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-probe-"));
  const shellPath = join(dir, "sh");
  const answer = `###uname\nLinux h 6.8.0\n###tools\n${tools}\n###end`;
  await writeFile(shellPath, `#!/bin/sh\nprintf '%s\\n' '${answer.replace(/\n/g, "' '")}'\n`, { mode: 0o755 });
  resetActiveConnectionsForTest();
  setActiveConnection({ type: "local", profile: { type: "local", id: "p", displayName: "p", shellPath, createdAt: "", updatedAt: "" }, connectedAt: "", meta: {} }, "wsA");
}

test("propose_lab_check gates on the probe's missing tools, not the model's, and re-probes after a rejection", { skip: process.platform === "win32" }, async () => {
  await fakeProbeConnection("present:grep\nmissing:ss\nmissing:netstat");
  let probes = 0;
  const s = await assistantSetup(spyLearning().learning, async () => {
    probes++;
    return { os: "Linux", kernel: null, distro: null, shell: null, present: [], missing: ["grep"] };
  });
  try {
    const id = await s.init();
    await s.send(id);
    assert.equal(probes, 1);
    const grepCheck = { ...check, id: "grep", verificationCommand: "grep x f" };
    const ok = await s.tool(id, "propose_lab_check")!.execute("c1", grepCheck, new AbortController().signal);
    assert.notEqual(ok.isError, true, "the model's claim that grep is missing does not block it");
    await s.send(id);
    assert.equal(probes, 1, "an accepted proposal keeps the cached snapshot");

    const ssCheck = { ...check, id: "port", verificationCommand: "ss -ltn | grep 8080" };
    const rejected = await s.tool(id, "propose_lab_check")!.execute("c2", ssCheck, new AbortController().signal);
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0]!.text, /missing on the target: ss/);
    assert.match(rejected.content[0]!.text, /netstat/);
    assert.deepEqual(((await s.call("lab-check-list", { sessionId: id })).checks as LabCheck[]).map((c) => c.id), ["grep"]);
    assert.equal(probes, 1, "the proposal itself does not probe");
    const again = await s.tool(id, "propose_lab_check")!.execute("c3", ssCheck, new AbortController().signal);
    assert.notEqual(again.isError, true, "after a rejection the cache entry is cleared");
    await s.send(id);
    assert.equal(probes, 2, "the next send probes again");
  } finally {
    resetActiveConnectionsForTest();
  }

  const fresh = await assistantSetup(spyLearning().learning);
  const id = await fresh.init();
  await fresh.send(id);
  const accepted = await fresh.tool(id, "propose_lab_check")!.execute("c1", { ...check, verificationCommand: "ss -ltn" }, new AbortController().signal);
  assert.notEqual(accepted.isError, true, "no snapshot: the proposal is not blocked");
});

test("propose_lab_check tells the model to use tools present on the target", async () => {
  const s = await assistantSetup(spyLearning().learning);
  const id = await s.init();
  await s.send(id);
  assert.match((s.tool(id, "propose_lab_check") as unknown as { description: string }).description, /present on the target/);
});

test("without a cheap slot the profile still records the lab check and a deterministic concept update", async () => {
  const workers = noWorkers(undefined);
  const s = await learningSetup({ workers });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check });
  assert.deepEqual(result.outcome, { kind: "passed" });
  await s.service.flushProfile("wsA");
  assert.equal(workers.calls.length, 1, "the worker was tried once");
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.labChecks.map((r) => [r.checkId, r.passed]), [[check.id, true]]);
  assert.deepEqual(profile.concepts.map((c) => c.label), [check.title]);
  assert.ok(s.events.some((e) => e.topic === "lab-check-result"));
});

test("profile updates are debounced into one worker call per workspace and a valid result is applied", async () => {
  const workers = noWorkers({ practiced: ["permessi"], mastered: [], misconceptions: ["chmod 777 risolve tutto"], resolved: [] });
  const s = await learningSetup({ workers, debounceMs: 60_000 });
  await Promise.all([
    s.call("lab-check-run", { workspaceId: "wsA", check }),
    s.call("lab-check-run", { workspaceId: "wsA", check: { ...check, id: "other" } }),
    s.call("learning-record-resolved", { workspaceId: "wsA", command: "ls -l", excerpt: "Permission denied" }),
  ]);
  await s.service.flushProfile("wsA");
  assert.equal(workers.calls.length, 1);
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.concepts.map((c) => c.label), ["permessi"]);
  assert.deepEqual(profile.misconceptions.map((m) => m.text), ["chmod 777 risolve tutto"]);
});

test("profile-reset-all deletes every workspace profile and is idempotent", async () => {
  const s = await learningSetup({ workers: noWorkers(undefined) });
  assert.deepEqual(await s.call("profile-reset-all", {}), { ok: true }, "no profile directory yet");
  await s.call("lab-check-run", { workspaceId: "wsA", check });
  await s.call("lab-check-run", { workspaceId: "wsB", check });
  await Promise.all([s.service.flushProfile("wsA"), s.service.flushProfile("wsB")]);
  assert.equal((await profileOf(s.dataDirectory, "wsB")).labChecks.length, 1);
  assert.deepEqual(await s.call("profile-reset-all", {}), { ok: true });
  assert.deepEqual(await s.call("profile-reset-all", {}), { ok: true });
  for (const workspaceId of ["wsA", "wsB"]) {
    const profile = await profileOf(s.dataDirectory, workspaceId);
    assert.deepEqual([profile.labChecks, profile.concepts], [[], []], workspaceId);
  }
});

test("learning-get-summary combines graph and profile into capped, redacted learner context", async () => {
  const learning = {
    graph: () => ({
      propositions: [{ id: "n1", name: "Permessi Unix token=abc123", createdAt: "2026-01-01T00:00:00.000Z" }],
      logicalEdges: [],
      nodeSessions: { n1: ["c1", "c2"] },
      sessions: { c1: "Chat", c2: "Chat 2" },
    }),
    listSessions: () => [],
  };
  const s = await learningSetup({ learning });
  await s.call("lab-check-run", { workspaceId: "wsA", check });
  await s.service.flushProfile("wsA");
  const summary = await s.call("learning-get-summary", { workspaceId: "wsA" });
  assert.equal(summary.ok, true);
  const text = String(summary.text);
  assert.match(text, /Permessi Unix/);
  assert.match(text, /Script eseguibile/);
  assert.doesNotMatch(text, /abc123/);
  assert.ok(text.length <= 1500);
  assert.match(String(summary.sourceLabel), /Studio/);

  const missing = await learningSetup();
  const empty = await missing.call("learning-get-summary", { workspaceId: "wsB" });
  assert.equal(empty.ok, true);
  assert.equal(empty.text, "");
  assert.equal((await missing.call("learning-get-summary", { workspaceId: "../x" })).ok, false);
});

test("profile-reset-all wins over a running worker and an update scheduled while it waits", async () => {
  const oldDelta = { practiced: ["concetto-vecchio"], mastered: [], misconceptions: [], resolved: [] };
  const releases: Array<() => void> = [];
  const workers: Pick<AssistantWorkers, "runSpec"> = {
    runSpec: () => new Promise((resolve) => releases.push(() => resolve(oldDelta))),
  };
  const s = await learningSetup({ workers, debounceMs: 5 });
  const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await s.call("learning-record-resolved", { workspaceId: "wsA", command: "ls", excerpt: "" });
  void s.service.flushProfile("wsA");
  while (releases.length < 1) await tick(1);
  const reset = s.call("profile-reset-all", {});
  await s.call("learning-record-resolved", { workspaceId: "wsA", command: "chmod +x run.sh", excerpt: "" });
  await tick(20);
  releases[0]?.();
  while (releases.length < 2) await tick(1);
  await tick(20);
  releases[1]?.();
  assert.deepEqual(await reset, { ok: true });
  await s.service.flushProfile("wsA");
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.concepts.map((c) => c.label), []);
});
