import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginAgentDefinition, PluginAgentSnapshot, PluginBackendContext } from "learnharness-plugin-api";
import { registerAssistantHandlers } from "../src/backend/assistant-manager.ts";
import { resetActiveConnectionsForTest, setActiveConnection } from "../src/backend/connection-manager.ts";
import type { TargetExec } from "../src/backend/lab-check-runner.ts";
import { readSessionChecks, writeSessionChecks } from "../src/backend/lab-check-store.ts";
import { readProfile } from "../src/backend/learning-store.ts";
import { registerLearningHandlers } from "../src/backend/learning-manager.ts";
import { allowedAssistantToolNames, type AssistantPermissionMode } from "../src/core/assistant-settings.ts";
import type { LabCheck, LabCheckOutcome } from "../src/core/lab-checks.ts";
import type { LearnerProfile } from "../src/core/learner-profile.ts";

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

function fakeExec(exitCode: number) {
  const commands: string[] = [];
  const exec: TargetExec = async (_dir, command) => {
    commands.push(command);
    return { ok: exitCode === 0, exitCode, stdout: "", stderr: "" };
  };
  return { exec, commands };
}

async function learningSetup(options: { exec?: TargetExec } = {}) {
  const dataDirectory = await mkdtemp(join(tmpdir(), "shelldesk-learn-"));
  const handlers = new Map<string, Handler>();
  const events: Array<{ topic: string; data: unknown }> = [];
  const ctx = {
    dataDirectory,
    handle: (name: string, fn: Handler) => { handlers.set(name, fn); return () => handlers.delete(name); },
    events: { emit: (topic: string, data: unknown) => events.push({ topic, data }) },
  } as unknown as PluginBackendContext;
  const service = registerLearningHandlers(ctx, { exec: options.exec ?? fakeExec(0).exec });
  const call = (name: string, input?: unknown) => {
    const handler = handlers.get(name);
    assert.ok(handler, `${name} is registered`);
    return handler(input) as Promise<Record<string, unknown>>;
  };
  return { dataDirectory, service, call, events, handlers };
}

async function assistantSetup(existingDirectory?: string) {
  const dataDirectory = existingDirectory ?? await mkdtemp(join(tmpdir(), "shelldesk-ai-learn-"));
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
      async send(id: string, text: string) {
        const snap = sessions.get(id)!;
        snap.messages.push({ role: "user", content: text, timestamp: 0 } as PluginAgentSnapshot["messages"][number]);
        return snap;
      },
      list: () => [...sessions.values()],
      delete(id: string) {
        if (!sessions.delete(id)) throw new Error(`Plugin agent session not found: ${id}`);
      },
      async answer(id: string, _toolCallId: string, text: string) { answers.push(text); return sessions.get(id)!; },
      subscribe: () => () => {},
      abort() {},
    },
  } as unknown as PluginBackendContext;
  registerAssistantHandlers(ctx, { workers: { summarizeLog: async () => null } });
  const call = (name: string, input?: unknown) => handlers.get(name)!(input) as Promise<Record<string, unknown>>;
  const init = async () => ((await call("ai-agent-init", {})) as { snapshot: { sessionId: string } }).snapshot.sessionId;
  const send = (sessionId: string) =>
    call("ai-agent-send", { sessionId, requestId: `r${++counter}`, userMessage: "hi", model: { provider: "p", id: "m" }, workspaceId: "wsA" });
  const definitionOf = (sessionId: string) => definitions.get(sessions.get(sessionId)!.definitionId)!;
  const tool = (sessionId: string, name: string) => definitionOf(sessionId).tools?.find((t) => t.name === name) as ExecutableTool | undefined;
  const setPending = (sessionId: string, pending: unknown[]) => { (sessions.get(sessionId) as { pending: unknown[] }).pending = pending; };
  return { call, init, send, tool, setPending, answers, dataDirectory };
}

test("lab check tools are allowed in every permission mode", () => {
  for (const mode of MODES) {
    const names = allowedAssistantToolNames(mode);
    assert.ok(names.includes("propose_lab_check"), mode);
    assert.ok(!names.includes("verify_lab_check"), mode);
  }
});

test("every mode registers propose_lab_check (server) and no verify_lab_check", async () => {
  for (const mode of MODES) {
    const s = await assistantSetup();
    await s.call("assistant-save-context-settings", { includePdf: true, includeTerminal: false, permissionMode: mode, pedagogicalMode: "socratic", systemPrompt: "x" });
    const id = await s.init();
    await s.send(id);
    assert.equal(s.tool(id, "propose_lab_check")?.kind ?? "server", "server", mode);
    assert.equal(s.tool(id, "verify_lab_check"), undefined, mode);
  }
});

test("propose_lab_check rejects a non read-only command and never stores it", async () => {
  const s = await assistantSetup();
  const id = await s.init();
  await s.send(id);
  const result = await s.tool(id, "propose_lab_check")!.execute("c1", { ...check, verificationCommand: "rm -rf /home/lab" }, new AbortController().signal);
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /read-only/);
  const listed = await s.call("lab-check-list", { sessionId: id });
  assert.deepEqual(listed.checks, []);
});

test("proposed checks survive a backend restart and are deleted with the session", async () => {
  const s = await assistantSetup();
  const id = await s.init();
  await s.send(id);
  await s.tool(id, "propose_lab_check")!.execute("call-1", check, new AbortController().signal);

  const restarted = await assistantSetup(s.dataDirectory);
  const listed = await restarted.call("lab-check-list", { sessionId: id });
  assert.deepEqual((listed.checks as LabCheck[]).map((c) => c.id), [check.id]);
  assert.deepEqual(listed.toolCallIds, { [check.id]: "call-1" });

  await restarted.call("ai-agent-reset", { sessionId: id, discard: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const again = await assistantSetup(s.dataDirectory);
  assert.deepEqual((await again.call("lab-check-list", { sessionId: id })).checks, []);
});

test("lab-check-list refuses a session id that is not a safe file name", async () => {
  const s = await assistantSetup();
  for (const bad of ["../x", "a/b", "", 3]) {
    assert.equal((await s.call("lab-check-list", { sessionId: bad })).ok, false);
  }
  assert.deepEqual(await readSessionChecks(s.dataDirectory, "../escape"), []);
  assert.equal(await writeSessionChecks(s.dataDirectory, "../escape", [{ check, toolCallId: null }]), false);
});

test("lab-check-run never executes a rejected command", async () => {
  const target = fakeExec(0);
  const s = await learningSetup({ exec: target.exec });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check: { ...check, verificationCommand: "chmod +x /home/lab/run.sh" } });
  assert.equal(result.ok, true);
  assert.equal((result.outcome as LabCheckOutcome).kind, "rejected");
  assert.deepEqual(target.commands, []);
});

test("an unavailable tool is not recorded in the profile", async () => {
  const exec: TargetExec = async () => ({ ok: false, exitCode: 127, stdout: "", stderr: "sh: ss: not found" });
  const s = await learningSetup({ exec });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check: { ...check, verificationCommand: "ss -ltn" } });
  assert.deepEqual(result.outcome, { kind: "unavailable", tool: "ss" });
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.labChecks, []);
  assert.ok(s.events.some((e) => e.topic === "lab-check-result"), "the card still gets the outcome");
});

test("a target execution error carries its message and is not recorded in the profile", async () => {
  const error = "With password authentication, commands run only while the SSH terminal of this connection is open and logged in. Open the terminal and log in, or use an SSH key or ssh-agent.";
  const exec: TargetExec = async () => ({ ok: false, exitCode: -1, stdout: "", stderr: "me@host: Permission denied (publickey,password).", error });
  const s = await learningSetup({ exec });
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check });
  assert.deepEqual(result.outcome, { kind: "error", message: error });
  const profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.labChecks, []);
});

/** A local profile whose "shell" prints a fixed probe answer, so the snapshot does not depend on the host's tools. */
async function fakeProbeConnection(tools: string) {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-probe-"));
  const shellPath = join(dir, "sh");
  const runLog = join(dir, "runs");
  const answer = `###uname\nLinux h 6.8.0\n###tools\n${tools}\n###end`;
  await writeFile(shellPath, `#!/bin/sh\necho run >> '${runLog}'\nprintf '%s\\n' '${answer.replace(/\n/g, "' '")}'\n`, { mode: 0o755 });
  resetActiveConnectionsForTest();
  setActiveConnection({ type: "local", profile: { type: "local", id: "p", displayName: "p", shellPath, createdAt: "", updatedAt: "" }, connectedAt: "", meta: {} }, "wsA");
  return async () => {
    try {
      return (await readFile(runLog, "utf8")).trim().split("\n").length;
    } catch {
      return 0;
    }
  };
}

test("propose_lab_check gates on the probe's missing tools, not the model's, and re-probes after a rejection", { skip: process.platform === "win32" }, async () => {
  const probeRuns = await fakeProbeConnection("present:grep\nmissing:ss\nmissing:netstat");
  const s = await assistantSetup();
  try {
    const id = await s.init();
    await s.send(id);
    assert.equal(await probeRuns(), 1);
    const grepCheck = { ...check, id: "grep", verificationCommand: "grep x f" };
    const ok = await s.tool(id, "propose_lab_check")!.execute("c1", grepCheck, new AbortController().signal);
    assert.notEqual(ok.isError, true, "the model's claim that grep is missing does not block it");
    await s.send(id);
    assert.equal(await probeRuns(), 1, "an accepted proposal keeps the cached snapshot");

    const ssCheck = { ...check, id: "port", verificationCommand: "ss -ltn | grep 8080" };
    const rejected = await s.tool(id, "propose_lab_check")!.execute("c2", ssCheck, new AbortController().signal);
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0]!.text, /missing on the target: ss/);
    assert.match(rejected.content[0]!.text, /netstat/);
    assert.deepEqual(((await s.call("lab-check-list", { sessionId: id })).checks as LabCheck[]).map((c) => c.id), ["grep"]);
    assert.equal(await probeRuns(), 1, "the proposal itself does not probe");
    const again = await s.tool(id, "propose_lab_check")!.execute("c3", ssCheck, new AbortController().signal);
    assert.notEqual(again.isError, true, "after a rejection the cache entry is cleared");
    await s.send(id);
    assert.equal(await probeRuns(), 2, "the next send probes again");
  } finally {
    resetActiveConnectionsForTest();
  }

  const fresh = await assistantSetup();
  const id = await fresh.init();
  await fresh.send(id);
  const accepted = await fresh.tool(id, "propose_lab_check")!.execute("c1", { ...check, verificationCommand: "ss -ltn" }, new AbortController().signal);
  assert.notEqual(accepted.isError, true, "no snapshot: the proposal is not blocked");
});

test("propose_lab_check tells the model to use tools present on the target", async () => {
  const s = await assistantSetup();
  const id = await s.init();
  await s.send(id);
  assert.match((s.tool(id, "propose_lab_check") as unknown as { description: string }).description, /present on the target/);
});

test("a passed lab check is recorded deterministically and attempts accumulate", async () => {
  const s = await learningSetup();
  const result = await s.call("lab-check-run", { workspaceId: "wsA", check });
  assert.deepEqual(result.outcome, { kind: "passed" });
  let profile = await profileOf(s.dataDirectory, "wsA");
  assert.deepEqual(profile.labChecks.map((r) => [r.checkId, r.title, r.passed, r.attempts]), [[check.id, check.title, true, 1]]);
  await s.call("lab-check-run", { workspaceId: "wsA", check });
  profile = await profileOf(s.dataDirectory, "wsA");
  assert.equal(profile.labChecks[0]?.attempts, 2);
  assert.ok(s.events.some((e) => e.topic === "lab-check-result"));
});

test("lab-check-result names the command it ran, so a card that was re-proposed with another command can ignore it", async () => {
  const s = await learningSetup();
  await s.call("lab-check-run", { workspaceId: "wsA", check });
  const event = s.events.find((e) => e.topic === "lab-check-result");
  assert.equal((event?.data as { verificationCommand?: unknown } | undefined)?.verificationCommand, check.verificationCommand);
});

test("profile-reset-all deletes every workspace profile and is idempotent", async () => {
  const s = await learningSetup();
  assert.deepEqual(await s.call("profile-reset-all", {}), { ok: true }, "no profile directory yet");
  await s.call("lab-check-run", { workspaceId: "wsA", check });
  await s.call("lab-check-run", { workspaceId: "wsB", check });
  assert.equal((await profileOf(s.dataDirectory, "wsB")).labChecks.length, 1);
  assert.deepEqual(await s.call("profile-reset-all", {}), { ok: true });
  assert.deepEqual(await s.call("profile-reset-all", {}), { ok: true });
  for (const workspaceId of ["wsA", "wsB"]) {
    const profile = await profileOf(s.dataDirectory, workspaceId);
    assert.deepEqual(profile.labChecks, [], workspaceId);
  }
});

test("profile-reset-all announces the reset only when it succeeded", async () => {
  const s = await learningSetup();
  const resetEvents = () => s.events.filter((e) => e.topic === "learning-profile-reset");
  await s.call("profile-reset-all", {});
  assert.equal(resetEvents().length, 1, "a successful reset tells open assistants to drop their cached history");

  const broken = await learningSetup();
  await writeFile(join(broken.dataDirectory, "learner-profiles"), "not a directory");
  assert.equal((await broken.call("profile-reset-all", {})).ok, false);
  assert.equal(broken.events.filter((e) => e.topic === "learning-profile-reset").length, 0);
});

test("learning-get-summary returns the lab-check history as capped, redacted text and readable items", async () => {
  const s = await learningSetup();
  await s.call("lab-check-run", { workspaceId: "wsA", check });
  await s.call("lab-check-run", { workspaceId: "wsA", check: { ...check, id: "secret", title: "Chiave token=abc123" } });
  const summary = await s.call("learning-get-summary", { workspaceId: "wsA" });
  assert.equal(summary.ok, true);
  const text = String(summary.text);
  assert.match(text, /Script eseguibile: passed \(1 attempt\)/);
  assert.doesNotMatch(text, /abc123/);
  assert.ok(text.length <= 1500);
  assert.match(String(summary.sourceLabel), /2 verifiche pratiche/);
  assert.ok((summary.items as string[]).includes("Script eseguibile: superata (1 tentativo)"));
  assert.ok(!(summary.items as string[]).join("\n").includes("abc123"));

  const missing = await learningSetup();
  const empty = await missing.call("learning-get-summary", { workspaceId: "wsB" });
  assert.deepEqual([empty.ok, empty.text, empty.items], [true, "", []]);
  assert.equal((await missing.call("learning-get-summary", { workspaceId: "../x" })).ok, false);
  assert.equal(missing.handlers.has("learning-record-resolved"), false);
});
