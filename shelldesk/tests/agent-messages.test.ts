import assert from "node:assert/strict";
import { test } from "node:test";
import { extractUserQuestionText, projectAgentSnapshot } from "../src/core/agent-messages.ts";

test("extractUserQuestionText strips injected PDF and terminal context", () => {
  const raw = [
    "User question:\nPerché il servizio nginx non parte?",
    '<active_pdf name="Guide.pdf" pages="1,2">\ntesto del pdf\n</active_pdf>',
    '<terminal_output target="Docker · web">\nexit 1\n</terminal_output>',
  ].join("\n\n");

  assert.equal(extractUserQuestionText(raw), "Perché il servizio nginx non parte?");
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
  assert.deepEqual(projected.messages[1]?.toolsUsed, ["read_pdf", "exec_command"]);
  assert.deepEqual(projected.pendingCommands, [
    {
      toolCallId: "tc-2",
      toolName: "exec_command",
      command: "ss -tulpn",
      reason: "List listening sockets",
    },
  ]);
});
