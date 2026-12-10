import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldShowTyping } from "../src/core/assistant-typing.ts";

const streamedAnswer = { role: "assistant", text: "Ecco la spiegazione", hasRunningTool: false } as const;
const silentAnswer = { role: "assistant", text: "", hasRunningTool: false } as const;

test("typing dots never show while the agent is idle", () => {
  assert.equal(shouldShowTyping({ busy: false, last: undefined }), false);
  assert.equal(shouldShowTyping({ busy: false, last: { role: "user", text: "Ciao", hasRunningTool: false } }), false);
});

test("typing dots show while busy until the answer has visible content", () => {
  assert.equal(shouldShowTyping({ busy: true, last: undefined }), true);
  assert.equal(shouldShowTyping({ busy: true, last: { role: "user", text: "Ciao", hasRunningTool: false } }), true);
  assert.equal(shouldShowTyping({ busy: true, last: silentAnswer }), true);
});

test("typing dots hide once the assistant answer is streaming text", () => {
  assert.equal(shouldShowTyping({ busy: true, last: streamedAnswer }), false);
});

test("whitespace-only assistant text does not count as visible content", () => {
  assert.equal(shouldShowTyping({ busy: true, last: { role: "assistant", text: "  \n", hasRunningTool: false } }), true);
});

test("typing dots hide while a tool call of the answer is running", () => {
  assert.equal(shouldShowTyping({ busy: true, last: { role: "assistant", text: "", hasRunningTool: true } }), false);
});
