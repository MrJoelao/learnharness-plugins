import { test } from "node:test";
import assert from "node:assert/strict";
import { activate as activateBackend } from "../src/backend.ts";

test("ShellDesk: backend registers simulation mode correctly", () => {
  let registeredMode: unknown = null;
  const handles = new Map<string, (input: unknown) => unknown>();

  const dummyCtx: any = {
    registerMode(def: unknown) {
      registeredMode = def;
      return () => { registeredMode = null; };
    },
    handle(name: string, handler: (input: unknown) => unknown) {
      handles.set(name, handler);
      return () => { handles.delete(name); };
    }
  };

  const cleanup = activateBackend(dummyCtx);
  assert.ok(registeredMode);
  assert.equal((registeredMode as any).id, "shelldesk-mode");
  assert.equal((registeredMode as any).category, "Simulation");

  // Verify connection manager handlers are registered
  assert.ok(handles.has("cm-list-profiles"), "cm-list-profiles should be registered");
  assert.ok(handles.has("cm-save-profile"), "cm-save-profile should be registered");
  assert.ok(handles.has("cm-delete-profile"), "cm-delete-profile should be registered");
  assert.ok(handles.has("cm-test-docker"), "cm-test-docker should be registered");
  assert.ok(handles.has("cm-test-ssh"), "cm-test-ssh should be registered");
  assert.ok(handles.has("cm-get-active"), "cm-get-active should be registered");
  assert.ok(handles.has("cm-set-active"), "cm-set-active should be registered");
  assert.ok(handles.has("cm-connect-temporary"), "cm-connect-temporary should be registered");
  assert.ok(handles.has("cm-disconnect"), "cm-disconnect should be registered");
  assert.ok(handles.has("ai-get-model-catalog"), "AI model catalog operation should be registered");
  assert.ok(handles.has("ai-agent-init"), "AI agent init operation should be registered");
  assert.ok(handles.has("ai-agent-send"), "AI agent send operation should be registered");
  assert.ok(handles.has("ai-agent-answer"), "AI agent answer operation should be registered");
  assert.ok(handles.has("ai-agent-abort"), "AI agent abort operation should be registered");
  assert.ok(handles.has("ai-agent-reset"), "AI agent reset operation should be registered");

  cleanup();
  assert.equal(registeredMode, null);
});
