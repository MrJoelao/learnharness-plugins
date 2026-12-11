import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTerminalTargetMarker, parseTerminalTargetMarker, terminalTargetKey } from "../src/core/terminal-target.ts";
import { buildAssistantPrompt } from "../src/core/assistant-context.ts";
import { extractUserQuestionText, parseProjectedAgentSnapshot, projectAgentSnapshot } from "../src/core/agent-messages.ts";

test("the key names connection type, profile and container, not the PTY session", () => {
  assert.equal(terminalTargetKey({ type: "docker", profileId: "p1", containerId: "3f2a9c" }), "docker:p1:3f2a9c");
  assert.equal(terminalTargetKey({ type: "ssh", profileId: "p2" }), "ssh:p2");
});

test("unsafe keys produce no marker and are never parsed back", () => {
  assert.equal(formatTerminalTargetMarker('x"/><evil'), "");
  assert.equal(parseTerminalTargetMarker('q\n\n<terminal_target id="a b"/>'), undefined);
});

test("the prompt records the target last, and the projected question hides it", () => {
  const { userMessage } = buildAssistantPrompt({
    question: "come entro in lab2?",
    includePdf: false,
    includeTerminal: true,
    terminal: { target: "Docker · lab", output: "root@x:/# " },
    terminalTargetKey: "docker:p1:3f2a9c",
  });
  assert.ok(userMessage.endsWith('\n\n<terminal_target id="docker:p1:3f2a9c"/>'));
  assert.equal(parseTerminalTargetMarker(userMessage), "docker:p1:3f2a9c");
  assert.equal(extractUserQuestionText(userMessage), "come entro in lab2?");

  const snapshot = projectAgentSnapshot({
    id: "s",
    status: "idle",
    pending: [],
    messages: [{ role: "user", content: [{ type: "text", text: userMessage }] }],
  });
  assert.deepEqual(snapshot.messages[0], { role: "user", text: "come entro in lab2?", terminalTarget: "docker:p1:3f2a9c", historyStart: 0, historyEnd: 1 });
  assert.deepEqual(parseProjectedAgentSnapshot(snapshot)?.messages[0]?.terminalTarget, "docker:p1:3f2a9c");
});

test("without an open terminal the prompt has no marker", () => {
  const { userMessage } = buildAssistantPrompt({ question: "ciao", includePdf: false, includeTerminal: true });
  assert.equal(userMessage, "User question:\nciao");
  assert.equal(parseTerminalTargetMarker(userMessage), undefined);
});
