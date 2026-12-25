import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginAgentDefinition, PluginAgentSnapshot, PluginBackendContext } from "learnharness-plugin-api";
import { buildAssistantSystemInstructions } from "../src/core/assistant-settings.ts";
import { registerAssistantHandlers } from "../src/backend/assistant-manager.ts";
import { resetActiveConnectionsForTest, setActiveConnection } from "../src/backend/connection-manager.ts";
import type { ActiveConnection } from "../src/types/connection.ts";

type Handler = (input: unknown) => Promise<unknown> | unknown;
interface InitResult { snapshot: { sessionId: string } }
interface AnswerResult { ok: boolean; error?: string }
interface ToolResult { content: Array<{ text: string }>; isError?: boolean }
interface ExecutableTool { name: string; execute(id: string, args: unknown, signal: AbortSignal): Promise<ToolResult> }

const localConn = (name: string): ActiveConnection => ({
  type: "local",
  profile: { type: "local", id: name, displayName: name, shellPath: "/bin/sh", createdAt: "", updatedAt: "" },
  connectedAt: "",
  meta: {},
});

async function setup() {
  const dataDirectory = await mkdtemp(join(tmpdir(), "shelldesk-iso-"));
  const handlers = new Map<string, Handler>();
  const definitions = new Map<string, PluginAgentDefinition>();
  const unregistered: string[] = [];
  const sessions = new Map<string, PluginAgentSnapshot>();
  const answers: string[] = [];
  const fail = { nextAnswer: false };
  let counter = 0;
  const ctx = {
    dataDirectory,
    signal: new AbortController().signal,
    handle: (name: string, fn: (input: unknown) => unknown) => { handlers.set(name, fn); return () => handlers.delete(name); },
    events: { emit() {} },
    web: { status: () => ({ available: false }) },
    inference: { catalog: async () => ({ models: [{ provider: "p", id: "m" }], defaults: undefined }) },
    documents: { extractPdfText: async (path: string) => `TEXT:${path}` },
    agents: {
      register(def: PluginAgentDefinition) {
        // Mirrors the host's identifier check in LearnHarness src/agent/plugin-agents.ts.
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(def.id)) throw new Error("Invalid definition id");
        if (definitions.has(def.id)) throw new Error(`duplicate ${def.id}`);
        definitions.set(def.id, def);
        return () => { unregistered.push(def.id); definitions.delete(def.id); };
      },
      create(definitionId: string) {
        if (!definitions.has(definitionId)) throw new Error("unavailable");
        const snap = { id: `s${++counter}`, definitionId, status: "idle", pending: [], messages: [] } as unknown as PluginAgentSnapshot;
        sessions.set(snap.id, snap);
        return snap;
      },
      get(id: string) {
        const snap = sessions.get(id);
        if (!snap) throw new Error("unknown");
        return snap;
      },
      async send(id: string, text: string) {
        const snap = sessions.get(id)!;
        snap.messages.push({ role: "user", content: text, timestamp: 0 } as PluginAgentSnapshot["messages"][number]);
        return snap;
      },
      list: () => [...sessions.values()],
      fork(id: string, options: { definitionId: string; messageCount: number }) {
        if (!definitions.has(options.definitionId)) throw new Error("unavailable");
        const source = sessions.get(id)!;
        const snap = { ...source, id: `s${++counter}`, definitionId: options.definitionId, messages: source.messages.slice(0, options.messageCount) } as PluginAgentSnapshot;
        sessions.set(snap.id, snap);
        return snap;
      },
      rewind(id: string, messageCount: number) {
        const snap = sessions.get(id)!;
        snap.messages.splice(messageCount);
        return snap;
      },
      delete(id: string) {
        if (!sessions.delete(id)) throw new Error(`Plugin agent session not found: ${id}`);
      },
      async answer(id: string, _toolCallId: string, text: string) {
        if (fail.nextAnswer) { fail.nextAnswer = false; throw new Error("answer failed"); }
        answers.push(text);
        return sessions.get(id)!;
      },
      subscribe: () => () => {},
      abort() {},
    },
  } as unknown as PluginBackendContext;
  registerAssistantHandlers(ctx, {
    workers: { summarizeLog: async () => null },
  });
  const call = (name: string, input?: unknown) => handlers.get(name)!(input);
  const send = (sessionId: string, extra: Record<string, unknown>) =>
    call("ai-agent-send", { sessionId, requestId: `r-${Math.random().toString(36).slice(2)}`, userMessage: "hi", model: { provider: "p", id: "m" }, ...extra });
  return { dataDirectory, definitions, unregistered, sessions, answers, fail, call, send };
}

async function runToolResult(def: PluginAgentDefinition, name: string, args: unknown) {
  const tool = def.tools?.find((t) => t.name === name) as ExecutableTool | undefined;
  assert.ok(tool, `${name} is registered`);
  return tool.execute("c", args, new AbortController().signal);
}

async function runTool(def: PluginAgentDefinition, name: string, args: unknown): Promise<string> {
  return (await runToolResult(def, name, args)).content[0]!.text;
}

const readPdf = (def: PluginAgentDefinition) => runTool(def, "read_pdf", { pages: "1" });
const initSession = async (s: Awaited<ReturnType<typeof setup>>) => ((await s.call("ai-agent-init", {})) as InitResult).snapshot.sessionId;

test("two sessions' tools resolve their own workspace and PDF", async () => {
  const s = await setup();
  for (const [ws, tab] of [["wsA", "tabA"], ["wsB", "tabB"]] as const) {
    await mkdir(join(s.dataDirectory, "pdf-cache", ws), { recursive: true });
    await writeFile(join(s.dataDirectory, "pdf-cache", ws, `${tab}.pdf`), "x");
  }
  const a = await initSession(s);
  const b = await initSession(s);
  await s.send(a, { workspaceId: "wsA", activePdfTabId: "tabA" });
  await s.send(b, { workspaceId: "wsB", activePdfTabId: "tabB" });
  const defA = s.definitions.get(s.sessions.get(a)!.definitionId)!;
  const defB = s.definitions.get(s.sessions.get(b)!.definitionId)!;
  assert.notEqual(defA, defB);
  assert.match(await readPdf(defA), /wsA[\\/]tabA\.pdf/);
  assert.match(await readPdf(defB), /wsB[\\/]tabB\.pdf/);
});

test("changing the model for one session never unregisters another session's definition", async () => {
  const s = await setup();
  const a = await initSession(s);
  const b = await initSession(s);
  await s.send(a, { workspaceId: "wsA" });
  await s.send(b, { workspaceId: "wsB" });
  const defIdA = s.sessions.get(a)!.definitionId;
  const defIdB = s.sessions.get(b)!.definitionId;
  (s.sessions.get(a) as { status: string }).status = "running";
  await s.send(b, { workspaceId: "wsB", model: { provider: "p", id: "other" } });
  assert.ok(s.definitions.has(defIdA), "A's definition survives");
  assert.deepEqual(s.unregistered, [defIdB], "only B's definition was replaced");
  assert.equal(s.definitions.get(defIdB)!.model.id, "other");
});

test("ai-agent-reset unregisters the old session's definition and starts a fresh one", async () => {
  const s = await setup();
  const a = await initSession(s);
  await s.send(a, { workspaceId: "wsA" });
  const oldDefinition = s.sessions.get(a)!.definitionId;
  const result = (await s.call("ai-agent-reset", { sessionId: a })) as InitResult;
  assert.ok(s.unregistered.includes(oldDefinition), "old definition was unregistered");
  assert.ok(!s.definitions.has(oldDefinition));
  assert.notEqual(result.snapshot.sessionId, a);
  assert.ok(s.definitions.has(s.sessions.get(result.snapshot.sessionId)!.definitionId), "the new session has its own definition");
});

test("exec_command of a session runs against that session's workspace connection", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  setActiveConnection(localConn("target-A"), "wsA");
  setActiveConnection(localConn("target-B"), "wsB");
  const s = await setup();
  await s.call("assistant-save-context-settings", { includePdf: true, includeTerminal: false, permissionMode: "autonomous", systemPrompt: "x" });
  const a = await initSession(s);
  const b = await initSession(s);
  await s.send(a, { workspaceId: "wsA" });
  await s.send(b, { workspaceId: "wsB" });
  const defA = s.definitions.get(s.sessions.get(a)!.definitionId)!;
  const defB = s.definitions.get(s.sessions.get(b)!.definitionId)!;
  assert.match(await runTool(defA, "exec_command", { command: "true" }), /Target: Locale · target-A/);
  assert.match(await runTool(defB, "exec_command", { command: "true" }), /Target: Locale · target-B/);
});

async function pendingSession(s: Awaited<ReturnType<typeof setup>>) {
  const id = await initSession(s);
  (s.sessions.get(id) as { pending: unknown[] }).pending = [{ toolCallId: "t1", toolName: "exec_command", input: { command: "true" } }];
  return id;
}
const approve = (s: Awaited<ReturnType<typeof setup>>, sessionId: string, extra: Record<string, unknown> = {}) =>
  s.call("ai-agent-answer", { sessionId, toolCallId: "t1", requestId: "r", approved: true, ...extra }) as Promise<AnswerResult>;

test("approve without a session context runs on the request's workspace, never another workspace's connection", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  setActiveConnection(localConn("target-A"), "wsA");
  setActiveConnection(localConn("target-B"), "wsB");
  const s = await setup();
  const id = await pendingSession(s);
  assert.equal((await approve(s, id, { workspaceId: "wsB" })).ok, true);
  assert.match(s.answers[0]!, /Target: Locale · target-B/);
});

test("approve with neither a session context nor a workspace is refused and executes nothing", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  const s = await setup();
  const id = await pendingSession(s);
  for (const extra of [{}, { workspaceId: "../x" }]) {
    const result = await approve(s, id, extra);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /workspace/i);
  }
  assert.deepEqual(s.answers, []);
});

test("autonomous exec_command without a workspace is refused and runs nothing", async (t) => {
  t.after(() => resetActiveConnectionsForTest());
  resetActiveConnectionsForTest();
  const s = await setup();
  await s.call("assistant-save-context-settings", { includePdf: true, includeTerminal: false, permissionMode: "autonomous", systemPrompt: "x" });
  const id = await initSession(s);
  await s.send(id, {});
  const def = s.definitions.get(s.sessions.get(id)!.definitionId)!;
  const text = await runTool(def, "exec_command", { command: "true" });
  assert.match(text, /workspace/i);
  assert.doesNotMatch(text, /Exit code|Target:/);
});

test("changing pedagogicalMode rebuilds the agent definition", async () => {
  const s = await setup();
  const base = { includePdf: true, includeTerminal: false, permissionMode: "read_only", systemPrompt: "x" };
  await s.call("assistant-save-context-settings", { ...base, pedagogicalMode: "socratic" });
  const a = await initSession(s);
  await s.send(a, {});
  const defId = s.sessions.get(a)!.definitionId;
  const before = s.definitions.get(defId)!;
  await s.call("assistant-save-context-settings", { ...base, pedagogicalMode: "copilot" });
  await s.send(a, {});
  assert.notEqual(s.definitions.get(defId), before);
});

test("a persisted pending item of a retired tool is answered on init and never projected as a command", async () => {
  const s = await setup();
  const first = await initSession(s);
  (s.sessions.get(first) as { pending: unknown[] }).pending = [
    { toolCallId: "old", toolName: "verify_lab_check", input: {} },
    { toolCallId: "t1", toolName: "exec_command", input: { command: "ls" } },
  ];
  const again = (await s.call("ai-agent-init", { sessionId: first })) as { snapshot: { pendingCommands: Array<{ toolCallId: string }> } };
  assert.equal(s.answers.length, 1);
  assert.match(s.answers[0]!, /retired/);
  assert.deepEqual(again.snapshot.pendingCommands.map((p) => p.toolCallId), ["t1"]);
});

test("a retired pending answer that fails is retried on the next init", async () => {
  const s = await setup();
  const first = await initSession(s);
  (s.sessions.get(first) as { pending: unknown[] }).pending = [{ toolCallId: "old", toolName: "verify_lab_check", input: {} }];
  s.fail.nextAnswer = true;
  await s.call("ai-agent-init", { sessionId: first });
  assert.equal(s.answers.length, 0);
  await s.call("ai-agent-init", { sessionId: first });
  assert.equal(s.answers.length, 1);
  await s.call("ai-agent-init", { sessionId: first });
  assert.equal(s.answers.length, 1);
});

test("a lab check proposed while the session is reset is not persisted", async () => {
  const s = await setup();
  await s.call("assistant-save-context-settings", { includePdf: true, includeTerminal: false, permissionMode: "read_only", systemPrompt: "x" });
  const id = await initSession(s);
  await s.send(id, {});
  const def = s.definitions.get(s.sessions.get(id)!.definitionId)!;
  const pending = runTool(def, "propose_lab_check", { id: "c1", title: "t", objective: "o", hint: "h", verificationCommand: "test -f /tmp/x" });
  await s.call("ai-agent-reset", { sessionId: id, discard: true });
  const text = await pending;
  assert.match(text, /reset/);
  const listed = (await s.call("lab-check-list", { sessionId: id })) as { checks: unknown[] };
  assert.deepEqual(listed.checks, []);
});

test("ai-agent-send applies a per-request pedagogical mode over the global default", async () => {
  const s = await setup();
  const a = await initSession(s);
  const b = await initSession(s);
  await s.send(a, { workspaceId: "wsA", pedagogicalMode: "copilot" });
  await s.send(b, { workspaceId: "wsB", pedagogicalMode: "bogus" });
  const instructionsA = s.definitions.get(s.sessions.get(a)!.definitionId)!.instructions;
  const instructionsB = s.definitions.get(s.sessions.get(b)!.definitionId)!.instructions;
  const copilot = buildAssistantSystemInstructions("p", "read_only", "copilot", { hasPdf: false, hasTarget: false, webEnabled: false });
  const socratic = buildAssistantSystemInstructions("p", "read_only", "socratic", { hasPdf: false, hasTarget: false, webEnabled: false });
  const diff = (x: string, y: string) => x.split("\n").filter((line) => !y.split("\n").includes(line));
  for (const line of diff(copilot, socratic)) assert.ok(instructionsA.includes(line) && !instructionsB.includes(line));
  for (const line of diff(socratic, copilot)) assert.ok(instructionsB.includes(line) && !instructionsA.includes(line));
});

type HistoryResult = { ok: boolean; entries: { id: string; title: string }[] };

test("a new chat keeps the previous one in the history, but drops a chat nobody wrote in", async () => {
  const s = await setup();
  const blank = await initSession(s);
  const first = ((await s.call("ai-agent-reset", { sessionId: blank })) as InitResult).snapshot.sessionId;
  assert.ok(!s.sessions.has(blank), "an unused chat is not kept");
  await s.send(first, { userMessage: "Come configuro SSH?" });
  const second = ((await s.call("ai-agent-reset", { sessionId: first })) as InitResult).snapshot.sessionId;
  assert.ok(s.sessions.has(first), "the written chat is kept");
  const history = (await s.call("ai-agent-history")) as HistoryResult;
  assert.deepEqual(history.entries.map((e) => [e.id, e.title]), [[first, "Come configuro SSH?"]]);
  assert.ok(!history.entries.some((e) => e.id === second), "the empty current chat is not listed yet");
});

test("ai-agent-open resumes a saved chat and releases the one it leaves", async () => {
  const s = await setup();
  const first = await initSession(s);
  await s.send(first, { userMessage: "uno" });
  const second = ((await s.call("ai-agent-reset", { sessionId: first })) as InitResult).snapshot.sessionId;
  await s.send(second, { userMessage: "due" });
  const secondDefinition = s.sessions.get(second)!.definitionId;
  const opened = (await s.call("ai-agent-open", { sessionId: first, previousSessionId: second })) as InitResult;
  assert.equal(opened.snapshot.sessionId, first);
  assert.ok(s.definitions.has(s.sessions.get(first)!.definitionId), "the reopened chat can run again");
  assert.ok(!s.definitions.has(secondDefinition), "the chat left behind releases its definition");
  assert.ok(s.sessions.has(second), "but stays in the history");
  assert.deepEqual(await s.call("ai-agent-open", { sessionId: "missing" }), { ok: false, error: "Questa chat non esiste più." });
  assert.equal(((await s.call("ai-agent-open", { sessionId: "../x" })) as { ok: boolean }).ok, false);
});

test("ai-agent-delete removes a chat and its lab checks for good", async () => {
  const s = await setup();
  const id = await initSession(s);
  await s.send(id, { userMessage: "da eliminare" });
  const def = s.definitions.get(s.sessions.get(id)!.definitionId)!;
  await runTool(def, "propose_lab_check", { id: "c1", title: "t", objective: "o", hint: "h", verificationCommand: "test -f /tmp/x" });
  assert.deepEqual(await s.call("ai-agent-delete", { sessionId: id }), { ok: true });
  assert.ok(!s.sessions.has(id));
  assert.ok(!s.definitions.has(def.id));
  assert.deepEqual(((await s.call("lab-check-list", { sessionId: id })) as { checks: unknown[] }).checks, []);
  assert.deepEqual(((await s.call("ai-agent-history")) as HistoryResult).entries, []);
  assert.deepEqual(await s.call("ai-agent-delete", { sessionId: id }), { ok: true }, "deleting twice is harmless");
});

type CutResult = { ok: boolean; error?: string; snapshot: { sessionId: string; messages: { role: string; text: string }[] } };
type CheckList = { checks: { id: string }[] };

/** One turn whose reply proposed lab check `checkId` through tool call `callId`. */
async function answeredTurn(s: Awaited<ReturnType<typeof setup>>, id: string, question: string, callId: string, checkId: string): Promise<void> {
  await s.send(id, { userMessage: question });
  const def = s.definitions.get(s.sessions.get(id)!.definitionId)!;
  const tool = def.tools?.find((t) => t.name === "propose_lab_check") as ExecutableTool;
  await tool.execute(callId, { id: checkId, title: "t", objective: "o", hint: "h", verificationCommand: "test -f /tmp/x" }, new AbortController().signal);
  (s.sessions.get(id)!.messages as unknown[]).push(
    { role: "assistant", content: [{ type: "toolCall", id: callId, name: "propose_lab_check", arguments: {} }] },
    { role: "toolResult", toolCallId: callId, content: [] },
    { role: "assistant", content: [{ type: "text", text: `risposta a ${question}` }] },
  );
}

test("ai-agent-branch copies the chat up to a reply, with its lab checks, and switches to it", async () => {
  const s = await setup();
  const id = await initSession(s);
  await answeredTurn(s, id, "uno", "call-1", "check-1");
  await answeredTurn(s, id, "due", "call-2", "check-2");
  const sourceDefinition = s.sessions.get(id)!.definitionId;
  const branched = (await s.call("ai-agent-branch", { sessionId: id, messageCount: 4 })) as CutResult;
  assert.equal(branched.ok, true);
  const branch = branched.snapshot.sessionId;
  assert.notEqual(branch, id);
  assert.deepEqual(branched.snapshot.messages.map((m) => m.text), ["uno", "risposta a uno"]);
  assert.equal(s.sessions.get(id)!.messages.length, 8, "the source chat is untouched");
  assert.ok(!s.definitions.has(sourceDefinition), "the chat left behind releases its definition");
  assert.ok(s.definitions.has(s.sessions.get(branch)!.definitionId), "the branch can run");
  assert.deepEqual(((await s.call("lab-check-list", { sessionId: branch })) as CheckList).checks.map((c) => c.id), ["check-1"]);
  assert.deepEqual(((await s.call("lab-check-list", { sessionId: id })) as CheckList).checks.map((c) => c.id), ["check-1", "check-2"]);
  assert.equal(((await s.call("ai-agent-branch", { sessionId: id, messageCount: 2 })) as CutResult).ok, false, "a branch never splits a turn");
});

test("ai-agent-rewind cuts before a user message and drops the lab checks after it", async () => {
  const s = await setup();
  const id = await initSession(s);
  await answeredTurn(s, id, "uno", "call-1", "check-1");
  await answeredTurn(s, id, "due", "call-2", "check-2");
  const rewound = (await s.call("ai-agent-rewind", { sessionId: id, messageCount: 4 })) as CutResult;
  assert.equal(rewound.ok, true);
  assert.deepEqual(rewound.snapshot.messages.map((m) => m.text), ["uno", "risposta a uno"]);
  assert.deepEqual(((await s.call("lab-check-list", { sessionId: id })) as CheckList).checks.map((c) => c.id), ["check-1"]);
  assert.equal(((await s.call("ai-agent-rewind", { sessionId: id, messageCount: 1 })) as CutResult).ok, false, "only before a user message");
  s.sessions.get(id)!.status = "running";
  assert.deepEqual(await s.call("ai-agent-rewind", { sessionId: id, messageCount: 0 }), { ok: false, error: "Attendi che l’assistente finisca di rispondere." });
});

test("read_pdf names only the pages the PDF has, for direct and fallback reads", async () => {
  const s = await setup();
  await mkdir(join(s.dataDirectory, "pdf-cache", "wsA"), { recursive: true });
  await writeFile(join(s.dataDirectory, "pdf-cache", "wsA", "tabA.pdf"), "x");
  const id = await initSession(s);
  await s.send(id, { workspaceId: "wsA", activePdfTabId: "tabA", activePdfTotalPages: 20 });
  const def = s.definitions.get(s.sessions.get(id)!.definitionId)!;
  assert.match(await runTool(def, "read_pdf", { pages: "18-22" }), /^\[PDF pages read: 18-20\] \[PDF tab: tabA\]/);
  assert.match(await runTool(def, "read_pdf", { pages: "25" }), /outside this PDF/);
  for (const pages of ["25", "all", "2, 7-"]) {
    const result = await runToolResult(def, "read_pdf", { pages });
    assert.equal(result.isError, true, pages);
    assert.match(result.content[0]!.text, pages === "25" ? /outside this PDF/ : /Unrecognised page spec/);
  }
  assert.match(await runTool(def, "read_pdf", { question: "q", pages: "19-30" }), /^\[PDF pages read: 19-20\] \[PDF tab: tabA\]/);
  assert.match(await runTool(def, "read_pdf", { question: "q" }), /^\[PDF pages read: 1-5\] \[PDF tab: tabA\]/);
});
