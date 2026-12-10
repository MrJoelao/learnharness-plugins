import assert from "node:assert/strict";
import { test } from "node:test";
import { decideRetry, retryErrorMessage, retryPathOf, type RetryDecision } from "../src/core/assistant-retry.ts";
import { extractUserQuestionText, projectAgentSnapshot, visibleMessages, type ProjectedAssistantMessage } from "../src/core/agent-messages.ts";

const base = { status: "error" as const, pending: [] };

test("retry runs when history ends with a user message or tool result", () => {
  assert.deepEqual(decideRetry({ ...base, messages: [{ role: "user" }] }), { action: "run" });
  assert.deepEqual(decideRetry({ ...base, messages: [{ role: "user" }, { role: "toolResult" }] }), { action: "run" });
});

test("retry resends only when the failed run committed an assistant message", () => {
  assert.deepEqual(decideRetry({ ...base, messages: [{ role: "user" }, { role: "assistant", content: [{ type: "text", text: "x" }] }] }), { action: "resend" });
});

test("retry does not resend when the failed turn followed a tool continuation", () => {
  const text = [{ type: "text", text: "x" }];
  const history = [{ role: "user" }, { role: "assistant", content: [{ type: "toolCall" }] }, { role: "toolResult" }, { role: "assistant", content: text }];
  assert.deepEqual(decideRetry({ ...base, messages: history }), { action: "error", reason: "not-resendable" });
  assert.deepEqual(decideRetry({ ...base, messages: [] }), { action: "error", reason: "not-resendable" });
  assert.deepEqual(decideRetry({ ...base, messages: [{ role: "assistant", content: text }] }), { action: "error", reason: "not-resendable" });
});

test("each retry error has its own message and tool dead ends do not suggest waiting", () => {
  assert.match(retryErrorMessage("busy"), /attendi/);
  assert.match(retryErrorMessage("unresolved-tools"), /strumento/);
  assert.doesNotMatch(retryErrorMessage("unresolved-tools"), /attendi/);
  assert.doesNotMatch(retryErrorMessage("not-resendable"), /attendi/);
});

test("retryPathOf mirrors the backend decision over projected messages", () => {
  assert.equal(retryPathOf([]), "none");
  assert.equal(retryPathOf([{ role: "user" }]), "run");
  assert.equal(retryPathOf([{ role: "user" }, { role: "assistant" }]), "resend");
  assert.equal(retryPathOf([{ role: "user" }, { role: "assistant", toolCalls: [{}] }]), "run");
  assert.equal(retryPathOf([{ role: "user" }, { role: "assistant" }, { role: "assistant" }]), "none");
});

const user = (text: string): ProjectedAssistantMessage => ({ role: "user", text });
const assistant = (text: string, failed?: true): ProjectedAssistantMessage => ({ role: "assistant", text, ...(failed ? { failed } : {}) });

test("visibleMessages hides a resent question that follows a failed or empty answer", () => {
  assert.deepEqual(visibleMessages([user("q"), assistant("", true), user("q"), assistant("ok")]), [user("q"), assistant("", true), assistant("ok")]);
  assert.deepEqual(visibleMessages([user("q"), assistant("part", true), user("q")]).map((m) => m.role), ["user", "assistant"]);
  assert.deepEqual(visibleMessages([user("q"), assistant(""), user("q"), assistant("x", true), user("q")]).map((m) => m.role), ["user", "assistant", "assistant"]);
});

test("visibleMessages keeps a deliberate repeat after a successful answer or a different question", () => {
  assert.equal(visibleMessages([user("q"), assistant("fine"), user("q")]).length, 3);
  assert.equal(visibleMessages([user("q"), assistant("", true), user("other")]).length, 3);
  assert.equal(visibleMessages([user("q"), assistant("", true), assistant("", true), user("q")]).length, 4);
});

test("retry returns the error for busy, pending and unresolved tool batches", () => {
  assert.deepEqual(decideRetry({ status: "running", pending: [], messages: [{ role: "user" }] }), { action: "error", reason: "busy" });
  assert.deepEqual(decideRetry({ status: "waiting", pending: [{}], messages: [{ role: "assistant" }] }), { action: "error", reason: "pending" });
  assert.deepEqual(decideRetry({ ...base, messages: [{ role: "assistant", content: [{ type: "toolCall" }] }] }), { action: "error", reason: "unresolved-tools" });
});

for (const tag of ["active_pdf", "active_document", "terminal_output", "learner_context"]) {
  test(`extractUserQuestionText strips <${tag}>`, () => {
    assert.equal(extractUserQuestionText(`User question:\nciao\n\n<${tag} name="a">\nSECRET\n</${tag}>`), "ciao");
  });
}

test("extractUserQuestionText strips learner_context without prefix", () => {
  assert.equal(extractUserQuestionText("ciao\n\n<learner_context>\nSECRET-LEARN\n</learner_context>"), "ciao");
});

const textPart = (text: string) => [{ type: "text", text }];
const toolPart = (id: string) => [{ type: "toolCall", id, name: "exec_command", arguments: { command: "ls" } }];
const rawUser = { role: "user", content: textPart("domanda") };
const rawAnswer = (content: unknown, stopReason = "stop") => ({ role: "assistant", content, stopReason });
const rawResult = (toolCallId: string) => ({ role: "toolResult", toolCallId, content: textPart("ok"), isError: false });

const retryAgreementCases: { name: string; status: "error" | "interrupted"; messages: unknown[]; decision: RetryDecision }[] = [
  { name: "a question", status: "error", messages: [rawUser], decision: { action: "run" } },
  { name: "a failed text answer", status: "error", messages: [rawUser, rawAnswer(textPart("x"), "error")], decision: { action: "resend" } },
  { name: "a text answer that stopped", status: "interrupted", messages: [rawUser, rawAnswer(textPart("x"))], decision: { action: "resend" } },
  { name: "an unresolved tool call", status: "error", messages: [rawUser, rawAnswer(toolPart("a"), "error")], decision: { action: "error", reason: "unresolved-tools" } },
  { name: "a finished tool call", status: "interrupted", messages: [rawUser, rawAnswer(toolPart("a")), rawResult("a")], decision: { action: "run" } },
  {
    name: "a failed answer after a tool result",
    status: "error",
    messages: [rawUser, rawAnswer(toolPart("a")), rawResult("a"), rawAnswer(textPart("x"), "error")],
    decision: { action: "error", reason: "not-resendable" },
  },
  { name: "a question after a failed answer", status: "error", messages: [rawUser, rawAnswer(textPart("x"), "error"), rawUser], decision: { action: "run" } },
  { name: "a question after a finished tool call", status: "error", messages: [rawUser, rawAnswer(toolPart("a")), rawResult("a"), rawUser], decision: { action: "run" } },
  {
    name: "a second unresolved tool call",
    status: "error",
    messages: [rawUser, rawAnswer(toolPart("a")), rawResult("a"), rawAnswer(toolPart("b"))],
    decision: { action: "error", reason: "unresolved-tools" },
  },
  { name: "an empty history", status: "error", messages: [], decision: { action: "error", reason: "not-resendable" } },
  { name: "an answer without a question", status: "error", messages: [rawAnswer(textPart("x"), "error")], decision: { action: "error", reason: "not-resendable" } },
];

for (const c of retryAgreementCases) {
  test(`retryPathOf agrees with decideRetry for ${c.name}`, () => {
    const decision = decideRetry({ status: c.status, pending: [], messages: c.messages });
    const projected = projectAgentSnapshot({ id: "s", status: c.status, messages: c.messages, pending: [] }).messages;
    assert.deepEqual(decision, c.decision);
    assert.equal(retryPathOf(projected), decision.action === "error" ? "none" : decision.action);
  });
}
