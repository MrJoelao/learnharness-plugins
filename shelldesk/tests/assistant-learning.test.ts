import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginAgentDefinition, PluginAgentSnapshot, PluginBackendContext } from "learnharness-plugin-api";
import { registerAssistantHandlers } from "../src/backend/assistant-manager.ts";
import type { AssistantWorkers } from "../src/backend/assistant-workers.ts";
import { getActiveConnection, resetActiveConnectionsForTest, setActiveConnection } from "../src/backend/connection-manager.ts";
import type { DockerExec, DockerExecResult } from "../src/backend/lab-sandbox.ts";
import type { TargetExec } from "../src/backend/lab-check-runner.ts";
import { readFlashcards } from "../src/backend/learning-store.ts";
import { registerLearningHandlers, type LearningService } from "../src/backend/learning-manager.ts";
import { allowedAssistantToolNames, type AssistantPermissionMode } from "../src/core/assistant-settings.ts";
import type { LabCheck, LabCheckOutcome } from "../src/core/lab-checks.ts";
import type { WorkerSpec } from "../src/core/worker-spec.ts";
import type { ActiveConnection } from "../src/types/connection.ts";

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

const localConn = (name: string): ActiveConnection => ({
  type: "local",
  profile: { type: "local", id: name, displayName: name, shellPath: "/bin/sh", createdAt: "", updatedAt: "" },
  connectedAt: "",
  meta: {},
});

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

function fakeDocker(respond: (args: readonly string[]) => DockerExecResult = () => ({ code: 0, stdout: "", stderr: "" })) {
  const calls: string[][] = [];
  const docker: DockerExec = async (args) => { calls.push([...args]); return respond(args); };
  return { docker, calls };
}

async function learningSetup(options: { workers?: Pick<AssistantWorkers, "runSpec">; exec?: TargetExec; docker?: DockerExec; learning?: unknown; debounceMs?: number } = {}) {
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
    docker: options.docker ?? fakeDocker().docker,
    debounceMs: options.debounceMs ?? 0,
  });
  const call = (name: string, input?: unknown) => {
    const handler = handlers.get(name);
    assert.ok(handler, `${name} is registered`);
    return handler(input) as Promise<Record<string, unknown>>;
  };
  return { dataDirectory, service, call, events, handlers };
}

async function assistantSetup(learning: Pick<LearningService, "runCheck">) {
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
  registerAssistantHandlers(ctx, { workers: { summarizeLog: async () => null, synthesizeEnvironment: async () => null }, learning });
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

test("without a cheap slot the profile still records the lab check and a deterministic concept update", async () => {
  const workers = noWorkers(undefined);
  const s = await learningSetup({ workers });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check });
  assert.deepEqual(result.outcome, { kind: "passed" });
  await s.service.flushProfile("wsA");
  assert.equal(workers.calls.length, 1, "the worker was tried once");
  const { profile } = (await s.call("profile-get", { workspaceId: "wsA" })) as { profile: { labChecks: Array<{ checkId: string; passed: boolean }>; concepts: Array<{ label: string }> } };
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
  const { profile } = (await s.call("profile-get", { workspaceId: "wsA" })) as { profile: { concepts: Array<{ label: string }>; misconceptions: Array<{ text: string }> } };
  assert.deepEqual(profile.concepts.map((c) => c.label), ["permessi"]);
  assert.deepEqual(profile.misconceptions.map((m) => m.text), ["chmod 777 risolve tutto"]);
  await s.call("profile-reset", { workspaceId: "wsA" });
  const reset = (await s.call("profile-get", { workspaceId: "wsA" })) as { profile: { concepts: unknown[] } };
  assert.deepEqual(reset.profile.concepts, []);
});

test("flashcards: drafts are not saved until approved, then the save round-trips with markdown", async () => {
  const workers = noWorkers({ cards: [{ front: "Cosa fa chmod +x?", back: "Aggiunge il permesso di esecuzione.", concept: "permessi" }] });
  const s = await learningSetup({ workers });
  const proposed = await s.call("flashcards-propose", { workspaceId: "wsA", trigger: { kind: "lab-check-passed", check } });
  assert.equal(proposed.ok, true);
  const drafts = proposed.drafts as Array<{ front: string }>;
  assert.equal(drafts.length, 1);
  const before = await readFlashcards(s.dataDirectory, "wsA", new Date().toISOString());
  assert.deepEqual(before.ok && before.value.cards, []);

  const saved = await s.call("flashcards-save", { workspaceId: "wsA", cards: drafts });
  assert.equal(saved.ok, true);
  assert.match(String(saved.markdown), /\*\*Q:\*\* Cosa fa chmod \+x\?/);
  const after = await readFlashcards(s.dataDirectory, "wsA", new Date().toISOString());
  assert.deepEqual(after.ok && after.value.cards.map((c) => c.front), ["Cosa fa chmod +x?"]);

  const noModel = await learningSetup({ workers: noWorkers(undefined) });
  assert.equal((await noModel.call("flashcards-propose", { workspaceId: "wsA", trigger: { kind: "request", topic: "chmod" } })).ok, false);
  assert.equal((await s.call("flashcards-save", { workspaceId: "wsA", cards: [{ front: "x" }] })).ok, false);
});

test("lab sandbox start attaches the workspace to the container and destroy restores the previous connection", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  setActiveConnection(localConn("mine"), "wsA");
  const docker = fakeDocker();
  const s = await learningSetup({ docker: docker.docker });
  const started = await s.call("lab-start", { workspaceId: "wsA", scenarioId: "wrong-permission" });
  assert.equal(started.ok, true);
  assert.deepEqual(started.lab, { scenarioId: "wrong-permission", containerName: "shelldesk-lab-wsA" });
  const attached = getActiveConnection("wsA");
  assert.equal(attached?.type, "docker");
  assert.equal(attached?.meta.containerId, "shelldesk-lab-wsA");

  const reset = await s.call("lab-reset", { workspaceId: "wsA" });
  assert.equal(reset.ok, true);
  assert.equal(getActiveConnection("wsA")?.type, "docker");

  const destroyed = await s.call("lab-destroy", { workspaceId: "wsA" });
  assert.equal(destroyed.ok, true);
  assert.equal(getActiveConnection("wsA")?.profile.id, "mine");
  assert.ok(docker.calls.some((args) => args.join(" ") === "rm -f shelldesk-lab-wsA"));
});

test("missing Docker degrades gracefully and leaves the connection untouched", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  setActiveConnection(localConn("mine"), "wsA");
  const docker = fakeDocker(() => ({ code: -1, stdout: "", stderr: "", error: "docker not found" }));
  const s = await learningSetup({ docker: docker.docker });
  const status = await s.call("lab-docker-status", {});
  assert.deepEqual(status.docker, { kind: "unavailable", reason: "docker not found" });
  const started = await s.call("lab-start", { workspaceId: "wsA", scenarioId: "wrong-permission" });
  assert.equal(started.ok, false);
  assert.match(String(started.error), /docker not found/);
  assert.equal(getActiveConnection("wsA")?.profile.id, "mine");
});

test("scenario checks run against the sandbox container", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  const containers: Array<string | undefined> = [];
  const exec: TargetExec = async (_dir, _command, options) => { containers.push(options?.containerId); return { ok: true, exitCode: 0, stdout: "", stderr: "" }; };
  const s = await learningSetup({ exec });
  const listed = (await s.call("lab-scenarios-list", {})).scenarios as Array<{ id: string; hints: string[]; check: LabCheck }>;
  assert.ok(listed.length >= 1 && listed.every((sc) => sc.hints.length === 3 && sc.check.id.startsWith("scenario-")));
  await s.call("lab-start", { workspaceId: "wsA", scenarioId: "wrong-permission" });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", scenarioId: "wrong-permission" });
  assert.equal(result.ok, true);
  assert.deepEqual(containers, ["shelldesk-lab-wsA"]);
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
