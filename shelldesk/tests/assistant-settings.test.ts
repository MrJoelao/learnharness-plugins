import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedAssistantToolNames,
  assistantMaxTurns,
  buildAssistantSystemInstructions,
  DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
  parseAssistantContextSettings,
} from "../src/core/assistant-settings.ts";

test("read_only mode allows read-only tools and excludes exec_command", () => {
  assert.deepEqual(allowedAssistantToolNames("read_only"), ["read_pdf", "web_search", "web_fetch"]);
});

test("confirm_commands and autonomous modes allow every tool including exec_command", () => {
  const all = ["read_pdf", "web_search", "web_fetch", "exec_command"];
  assert.deepEqual(allowedAssistantToolNames("confirm_commands"), all);
  assert.deepEqual(allowedAssistantToolNames("autonomous"), all);
});

test("read_only allows six turns so the model can call tools before answering", () => {
  assert.equal(assistantMaxTurns("read_only"), 6);
  assert.equal(assistantMaxTurns("confirm_commands"), 12);
  assert.equal(assistantMaxTurns("autonomous"), 12);
});

test("assistant settings default a missing system prompt for saved preferences", () => {
  assert.deepEqual(parseAssistantContextSettings({ includePdf: false, includeTerminal: true }), {
    ...DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
    includePdf: false,
    includeTerminal: true,
  });
});

test("assistant settings preserve a customized system prompt", () => {
  assert.deepEqual(parseAssistantContextSettings({
    includePdf: true,
    includeTerminal: false,
    permissionMode: "autonomous",
    systemPrompt: "Answer in Italian.",
  }), {
    includePdf: true,
    includeTerminal: false,
    permissionMode: "autonomous",
    systemPrompt: "Answer in Italian.",
  });
});

test("assistant settings reject invalid permissionMode and oversized prompts", () => {
  assert.equal(parseAssistantContextSettings({
    includePdf: true,
    includeTerminal: false,
    permissionMode: "invalid_mode",
  }), null);
  assert.equal(parseAssistantContextSettings({
    includePdf: true,
    includeTerminal: false,
    systemPrompt: "x".repeat(5_001),
  }), null);
});

test("buildAssistantSystemInstructions reflects each permission mode", () => {
  const readOnly = buildAssistantSystemInstructions("Base", "read_only", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: true,
  });
  assert.match(readOnly, /READ-ONLY/);
  assert.match(readOnly, /read-only tools `read_pdf`, `web_search` and `web_fetch`/);
  assert.match(readOnly, /Never claim to execute commands/);
  assert.match(readOnly, /never attempt to call `exec_command`/);

  const assisted = buildAssistantSystemInstructions("Base", "confirm_commands", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: true,
  });
  assert.match(assisted, /ASSISTED WITH CONFIRMATION/);
  assert.match(assisted, /read_pdf/);
  assert.match(assisted, /web_search/);
  assert.match(assisted, /exec_command/);

  const autonomous = buildAssistantSystemInstructions("Base", "autonomous", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: false,
  });
  assert.match(autonomous, /AUTONOMOUS \(FULL ACCESS\)/);
  assert.match(autonomous, /without asking confirmation/);
});
