import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedAssistantToolNames,
  assistantMaxTurns,
  ASSISTANT_PEDAGOGICAL_MODES,
  buildAssistantSystemInstructions,
  DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
  defaultProactiveHints,
  normalizeAssistantPedagogicalMode,
  resolveProactiveHints,
  resolvePedagogicalMode,
  parseAssistantContextSettings,
} from "../src/core/assistant-settings.ts";

test("read_only mode allows read-only tools and excludes exec_command", () => {
  assert.deepEqual(allowedAssistantToolNames("read_only"), ["read_pdf", "web_search", "web_fetch", "propose_lab_check"]);
});

test("confirm_commands and autonomous modes allow every tool including exec_command", () => {
  const all = ["read_pdf", "web_search", "web_fetch", "propose_lab_check", "exec_command"];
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
    pedagogicalMode: "socratic",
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
  const readOnly = buildAssistantSystemInstructions("Base", "read_only", "copilot", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: true,
  });
  assert.match(readOnly, /READ-ONLY/);
  assert.match(readOnly, /read-only tools `read_pdf`, `web_search` and `web_fetch`/);
  assert.match(readOnly, /Never claim to execute commands/);
  assert.match(readOnly, /never attempt to call `exec_command`/);

  const assisted = buildAssistantSystemInstructions("Base", "confirm_commands", "copilot", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: true,
  });
  assert.match(assisted, /ASSISTED WITH CONFIRMATION/);
  assert.match(assisted, /read_pdf/);
  assert.match(assisted, /web_search/);
  assert.match(assisted, /exec_command/);

  const autonomous = buildAssistantSystemInstructions("Base", "autonomous", "copilot", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: false,
  });
  assert.match(autonomous, /AUTONOMOUS \(FULL ACCESS\)/);
  assert.match(autonomous, /without asking confirmation/);
});

test("pedagogicalMode defaults to socratic and is parsed robustly", () => {
  assert.equal(DEFAULT_ASSISTANT_CONTEXT_SETTINGS.pedagogicalMode, "socratic");
  const base = { includePdf: true, includeTerminal: false };
  assert.equal(parseAssistantContextSettings(base)?.pedagogicalMode, "socratic");
  assert.equal(parseAssistantContextSettings({ ...base, pedagogicalMode: "bogus" })?.pedagogicalMode, "socratic");
  assert.equal(parseAssistantContextSettings({ ...base, pedagogicalMode: 3 })?.pedagogicalMode, "socratic");
  for (const mode of ["socratic", "copilot"] as const) {
    assert.equal(parseAssistantContextSettings({ ...base, pedagogicalMode: mode })?.pedagogicalMode, mode);
  }
  assert.equal(parseAssistantContextSettings({ ...base, pedagogicalMode: "scaffolding" })?.pedagogicalMode, "socratic");
  assert.equal(normalizeAssistantPedagogicalMode("scaffolding"), "socratic");
  assert.equal(normalizeAssistantPedagogicalMode("copilot"), "copilot");
});

test("pedagogical modes are exactly Tutor and Diretto", () => {
  assert.deepEqual(
    ASSISTANT_PEDAGOGICAL_MODES.map((mode) => [mode.value, mode.label]),
    [
      ["socratic", "Tutor"],
      ["copilot", "Diretto"],
    ],
  );
});

test("tutor instructions include skeleton guidance and the solution guardrail", () => {
  const text = buildAssistantSystemInstructions("Base", "autonomous", "socratic", {
    hasPdf: true,
    hasTarget: true,
    webEnabled: true,
  });
  assert.match(text, /partial skeleton with blanks/);
  assert.match(text, /check understanding after each step/);
  assert.match(text, /do not solve the exercise for the student by executing/i);
});

test("system instructions include only the active pedagogical mode, guardrail only when not copilot", () => {
  const caps = { hasPdf: true, hasTarget: true, webEnabled: true };
  const build = (mode: "socratic" | "copilot") =>
    buildAssistantSystemInstructions("Base", "autonomous", mode, caps);
  const marks = { socratic: /PEDAGOGICAL MODE: TUTOR/, copilot: /PEDAGOGICAL MODE: COPILOT/ };
  const guardrail = /do not solve the exercise for the student by executing/i;
  for (const mode of ["socratic", "copilot"] as const) {
    const text = build(mode);
    for (const other of ["socratic", "copilot"] as const) {
      assert.equal(marks[other].test(text), other === mode, `${mode} vs ${other}`);
    }
    assert.equal(guardrail.test(text), mode !== "copilot", `guardrail in ${mode}`);
  }
});

test("defaultProactiveHints is on only for supervised permission modes", () => {
  assert.equal(defaultProactiveHints("read_only"), true);
  assert.equal(defaultProactiveHints("confirm_commands"), true);
  assert.equal(defaultProactiveHints("autonomous"), false);
});

test("proactiveHints stays unset until chosen and an explicit value wins over the default", () => {
  const base = { includePdf: true, includeTerminal: false, permissionMode: "read_only" };
  const unset = parseAssistantContextSettings(base);
  assert.equal(unset !== null && "proactiveHints" in unset, false);
  assert.equal(unset && resolveProactiveHints(unset), true);
  const off = parseAssistantContextSettings({ ...base, proactiveHints: false });
  assert.equal(off?.proactiveHints, false);
  assert.equal(off && resolveProactiveHints(off), false);
  const on = parseAssistantContextSettings({ ...base, permissionMode: "autonomous", proactiveHints: true });
  assert.equal(on && resolveProactiveHints(on), true);
  const autonomous = parseAssistantContextSettings({ ...base, permissionMode: "autonomous" });
  assert.equal(autonomous && resolveProactiveHints(autonomous), false);
  const invalid = parseAssistantContextSettings({ ...base, proactiveHints: "yes" });
  assert.equal(invalid !== null && "proactiveHints" in invalid, false);
});

test("includeLearning is kept only when boolean", () => {
  assert.equal(parseAssistantContextSettings({ includePdf: true, includeTerminal: false, includeLearning: false })?.includeLearning, false);
  assert.equal(Object.hasOwn(parseAssistantContextSettings({ includePdf: true, includeTerminal: false, includeLearning: "no" }) ?? {}, "includeLearning"), false);
});

test("resolvePedagogicalMode prefers the workspace choice and falls back to the global default", () => {
  assert.equal(resolvePedagogicalMode(undefined, "copilot"), "copilot");
  assert.equal(resolvePedagogicalMode("socratic", "copilot"), "socratic");
  assert.equal(resolvePedagogicalMode("copilot", "socratic"), "copilot");
  assert.equal(resolvePedagogicalMode("scaffolding", "copilot"), "socratic");
  assert.equal(resolvePedagogicalMode("bogus", "copilot"), "copilot");
  assert.equal(resolvePedagogicalMode(null, "socratic"), "socratic");
});
