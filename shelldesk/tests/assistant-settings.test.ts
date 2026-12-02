import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAssistantSystemInstructions,
  DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
  parseAssistantContextSettings,
} from "../src/core/assistant-settings.ts";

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
