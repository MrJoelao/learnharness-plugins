import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldShowEmptyReplyNote } from "../src/core/assistant-empty-reply.ts";

const silent = { isLast: true, text: "" } as const;

test("a finished run with a silent last answer shows the note", () => {
  assert.equal(shouldShowEmptyReplyNote({ status: "idle", ...silent }), true);
});

test("the note waits while the run is still going", () => {
  assert.equal(shouldShowEmptyReplyNote({ status: "running", ...silent }), false);
  assert.equal(shouldShowEmptyReplyNote({ status: "waiting", ...silent }), false);
});

test("an answer with text never shows the note", () => {
  assert.equal(shouldShowEmptyReplyNote({ status: "idle", isLast: true, text: "Ecco" }), false);
  assert.equal(shouldShowEmptyReplyNote({ status: "idle", isLast: true, text: " \n" }), true);
});

test("only the last assistant answer can show the note", () => {
  assert.equal(shouldShowEmptyReplyNote({ status: "idle", ...silent, isLast: false }), false);
});

test("a silent answer after tool calls shows the note only on a clean finish", () => {
  assert.equal(shouldShowEmptyReplyNote({ status: "idle", isLast: true, text: "" }), true);
  assert.equal(shouldShowEmptyReplyNote({ status: "error", isLast: true, text: "" }), false);
  assert.equal(shouldShowEmptyReplyNote({ status: "interrupted", isLast: true, text: "" }), false);
});

test("error and interruption leave the explanation to the failure block", () => {
  assert.equal(shouldShowEmptyReplyNote({ status: "error", ...silent }), false);
  assert.equal(shouldShowEmptyReplyNote({ status: "interrupted", ...silent }), false);
});
