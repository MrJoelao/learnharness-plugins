import assert from "node:assert/strict";
import { test } from "node:test";
import { checksWithin, isTurnCut, isUserMessageCut, toolCallIdsOf } from "../src/core/chat-cut.ts";
import { projectAgentSnapshot, visibleMessages } from "../src/core/agent-messages.ts";

const history = [
  { role: "user", content: "User question:\nprimo" },
  { role: "assistant", content: [{ type: "text", text: "Provo" }, { type: "toolCall", id: "c1", name: "propose_lab_check", arguments: {} }] },
  { role: "toolResult", toolCallId: "c1", content: [] },
  { role: "assistant", content: [{ type: "text", text: "Fatto" }] },
  { role: "user", content: "User question:\nsecondo" },
  { role: "assistant", content: [{ type: "text", text: "Ok" }] },
];

test("projected messages carry the raw history range they come from", () => {
  const messages = visibleMessages(projectAgentSnapshot({ id: "s", status: "idle", pending: [], messages: history }).messages);
  assert.deepEqual(messages.map((m) => [m.role, m.historyStart, m.historyEnd]), [
    ["user", 0, 1],
    ["assistant", 1, 4],
    ["user", 4, 5],
    ["assistant", 5, 6],
  ]);
});

test("a streaming reply ends at the end of history", () => {
  const partial = { content: [{ type: "text", text: "..." }] };
  const messages = projectAgentSnapshot({ id: "s", status: "running", pending: [], messages: history.slice(0, 5), partial }).messages;
  assert.deepEqual([messages.at(-1)?.historyStart, messages.at(-1)?.historyEnd], [5, 5]);
});

test("edits cut before a user message, branches only at turn boundaries", () => {
  assert.equal(isUserMessageCut(history, 4), true);
  assert.equal(isUserMessageCut(history, 0), true);
  assert.equal(isUserMessageCut(history, 3), false);
  assert.equal(isUserMessageCut(history, 99), false);
  assert.equal(isTurnCut(history, 4), true);
  assert.equal(isTurnCut(history, 6), true);
  assert.equal(isTurnCut(history, 2), false);
  assert.equal(isTurnCut(history, 0), false);
  assert.equal(isTurnCut(history, 1.5), false);
});

test("lab checks follow the tool calls that are kept", () => {
  const entries = [{ id: "a", toolCallId: "c1" }, { id: "b", toolCallId: "c9" }, { id: "c", toolCallId: null }];
  const kept = toolCallIdsOf(history.slice(0, 4));
  assert.deepEqual([...kept], ["c1"]);
  assert.deepEqual(checksWithin(entries, kept, false).map((e) => e.id), ["a"]);
  assert.deepEqual(checksWithin(entries, kept, true).map((e) => e.id), ["a", "c"]);
  assert.deepEqual(toolCallIdsOf(history.slice(0, 1)).size, 0);
});
