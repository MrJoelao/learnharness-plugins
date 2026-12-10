import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TOOL_ARGS_CHARS, MAX_TOOL_OUTPUT_CHARS, extractUserQuestionText, parseProjectedAgentSnapshot, projectAgentSnapshot, visibleMessages, type ProjectedAssistantMessage } from "../src/core/agent-messages.ts";

test("extractUserQuestionText strips injected PDF and terminal context", () => {
  const raw = [
    "User question:\nPerché il servizio nginx non parte?",
    '<active_pdf name="Guide.pdf" pages="1,2">\ntesto del pdf\n</active_pdf>',
    '<terminal_output target="Docker · web">\nexit 1\n</terminal_output>',
  ].join("\n\n");

  assert.equal(extractUserQuestionText(raw), "Perché il servizio nginx non parte?");
});

test("extractUserQuestionText strips injected active_document context", () => {
  const raw = 'User question:\nSpiega\n\n<active_document name="a.ts" dirty="true">\nconst x = 1;\n</active_document>';
  assert.equal(extractUserQuestionText(raw), "Spiega");
});

test("projectAgentSnapshot merges multi-turn tool calls and exposes pending commands", () => {
  const projected = projectAgentSnapshot({
    id: "sess-1",
    status: "waiting",
    messages: [
      { role: "user", content: "User question:\nControlla le porte aperte\n\n<active_pdf name=\"Net.pdf\" pages=\"1\">abc</active_pdf>" },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "tc-1", name: "read_pdf", arguments: { question: "ports" } },
        ],
      },
      {
        role: "toolResult",
        toolName: "read_pdf",
        toolCallId: "tc-1",
        content: [{ type: "text", text: "Check ss -tulpn" }],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Devo verificare le porte sul container." },
          { type: "toolCall", id: "tc-2", name: "exec_command", arguments: { command: "ss -tulpn", reason: "List listening sockets" } },
        ],
      },
    ],
    pending: [
      {
        toolCallId: "tc-2",
        toolName: "exec_command",
        input: { command: "ss -tulpn", reason: "List listening sockets" },
      },
    ],
  });

  assert.equal(projected.sessionId, "sess-1");
  assert.equal(projected.status, "waiting");
  assert.equal(projected.messages.length, 2);
  assert.equal(projected.messages[0]?.role, "user");
  assert.equal(projected.messages[0]?.text, "Controlla le porte aperte");
  assert.equal(projected.messages[1]?.role, "assistant");
  assert.equal(projected.messages[1]?.text, "Devo verificare le porte sul container.");
  assert.deepEqual(projected.messages[1]?.toolCalls, [
    { id: "tc-1", name: "read_pdf", args: "question: ports", outcome: { status: "ok", output: "Check ss -tulpn" } },
    { id: "tc-2", name: "exec_command", args: "ss -tulpn", outcome: { status: "running" } },
  ]);
  assert.deepEqual(projected.pendingCommands, [
    {
      toolCallId: "tc-2",
      toolName: "exec_command",
      command: "ss -tulpn",
      reason: "List listening sockets",
    },
  ]);
});

function project(messages: unknown[]) {
  return projectAgentSnapshot({ id: "s", status: "idle", messages, pending: [] }).messages;
}

function call(id: string, name: string, args: Record<string, unknown>) {
  return { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] };
}

function result(id: string, text: string, isError = false) {
  return { role: "toolResult", toolCallId: id, toolName: "x", isError, content: [{ type: "text", text }] };
}

test("tool calls extract the main argument per tool", () => {
  const [m] = project([
    call("a", "web_search", { query: "nginx 502" }),
    call("b", "web_fetch", { url: "https://example.com/doc" }),
    call("c", "read_pdf", { pages: "1-3", question: "ports" }),
    call("d", "mystery", { foo: 1, bar: "x" }),
  ]);
  assert.deepEqual(m?.toolCalls?.map((t) => [t.name, t.args]), [
    ["web_search", "nginx 502"],
    ["web_fetch", "https://example.com/doc"],
    ["read_pdf", "pages: 1-3 · question: ports"],
    ["mystery", "foo: 1 · bar: x"],
  ]);
});

test("tool results pair by id and map error status", () => {
  const [m] = project([
    call("a", "exec_command", { command: "ls" }),
    call("b", "exec_command", { command: "rm x" }),
    result("b", "denied", true),
    result("a", "file1"),
  ]);
  assert.deepEqual(m?.toolCalls?.map((t) => t.outcome), [
    { status: "ok", output: "file1" },
    { status: "error", output: "denied" },
  ]);
});

test("tool args and output are redacted and truncated", () => {
  const [m] = project([
    call("a", "exec_command", { command: `export API_KEY=hunter2 && ${"x".repeat(1000)}` }),
    result("a", `TOKEN=abc123\n${"y".repeat(5000)}`),
  ]);
  const t = m?.toolCalls?.[0];
  assert.ok(t);
  assert.ok(!t.args.includes("hunter2"));
  assert.ok(t.args.includes("[REDACTED]"));
  assert.ok(t.args.length <= MAX_TOOL_ARGS_CHARS);
  assert.equal(t.outcome.status, "ok");
  if (t.outcome.status === "ok") {
    assert.ok(!t.outcome.output.includes("abc123"));
    assert.ok(t.outcome.output.length <= MAX_TOOL_OUTPUT_CHARS);
  }
});

test("parseProjectedAgentSnapshot accepts a well-formed snapshot and keeps optional fields", () => {
  const raw = {
    sessionId: "s1",
    status: "waiting",
    error: "boom",
    activeTool: "read_pdf",
    messages: [{ role: "assistant", text: "ciao", toolCalls: [{ id: "t", name: "read_pdf", args: "x", outcome: { status: "ok", output: "y" } }] }],
    pendingCommands: [{ toolCallId: "t", toolName: "exec_command", command: "ls", reason: "r" }],
  };
  assert.deepEqual(parseProjectedAgentSnapshot(raw), raw);
});

test("parseProjectedAgentSnapshot rejects malformed payloads", () => {
  const ok = { sessionId: "s1", status: "idle", messages: [], pendingCommands: [] };
  assert.notEqual(parseProjectedAgentSnapshot(ok), null);
  for (const bad of [
    null,
    "x",
    { ...ok, sessionId: 1 },
    { ...ok, status: "dead" },
    { ...ok, messages: {} },
    { ...ok, messages: [{ role: "system", text: "x" }] },
    { ...ok, messages: [{ role: "user", text: "x", toolCalls: [{ id: "t", name: "n", args: "", outcome: { status: "ok" } }] }] },
    { ...ok, pendingCommands: [{ toolCallId: "t" }] },
    { ...ok, error: 3 },
  ]) assert.equal(parseProjectedAgentSnapshot(bad), null);
});

test("extractUserQuestionText strips injected learner_context", () => {
  const raw = "User question:\nPerché?\n\n<learner_context>\nlivello: base\n</learner_context>";
  assert.equal(extractUserQuestionText(raw), "Perché?");
});

test("projectAgentSnapshot flags an assistant message whose run ended in error", () => {
  const projected = projectAgentSnapshot({
    id: "s",
    status: "error",
    pending: [],
    messages: [
      { role: "user", content: "User question:\nCiao" },
      { role: "assistant", content: [], stopReason: "error" },
    ],
  });
  assert.equal(projected.messages[1]?.failed, true);
  assert.equal(parseProjectedAgentSnapshot(projected)?.messages[1]?.failed, true);
  const ok = projectAgentSnapshot({
    id: "s",
    status: "idle",
    pending: [],
    messages: [{ role: "user", content: "x" }, { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" }],
  });
  assert.equal(ok.messages[1]?.failed, undefined);
});

test("visibleMessages hides the user turn repeated after a failed answer", () => {
  const user = (text: string): ProjectedAssistantMessage => ({ role: "user", text });
  const failed: ProjectedAssistantMessage = { role: "assistant", text: "", toolCalls: [], failed: true };
  assert.deepEqual(visibleMessages([user("a"), failed, user("a")]), [user("a"), failed]);
  assert.equal(visibleMessages([user("a"), failed, user("b")]).length, 3);
  const answered: ProjectedAssistantMessage = { role: "assistant", text: "risposta", toolCalls: [] };
  assert.equal(visibleMessages([user("a"), answered, user("a")]).length, 3);
});
