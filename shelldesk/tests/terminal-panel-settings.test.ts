import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_TERMINAL_PANEL_SETTINGS,
  parseTerminalPanelSettings,
} from "../src/core/terminal-panel-settings.ts";

test("terminal preferences default an omitted setting", () => {
  assert.deepEqual(parseTerminalPanelSettings({ autoHideSeconds: 30 }), {
    ...DEFAULT_TERMINAL_PANEL_SETTINGS,
    autoHideSeconds: 30,
  });
});

test("terminal preferences accept disabled auto-hide and shell Escape handling", () => {
  assert.deepEqual(parseTerminalPanelSettings({
    autoHideSeconds: 0,
    escapeBehavior: "terminal",
  }), DEFAULT_TERMINAL_PANEL_SETTINGS);
});

test("terminal preferences reject invalid timeout and Escape behavior", () => {
  assert.equal(parseTerminalPanelSettings({ autoHideSeconds: -1, escapeBehavior: "terminal" }), null);
  assert.equal(parseTerminalPanelSettings({ autoHideSeconds: 601, escapeBehavior: "terminal" }), null);
  assert.equal(parseTerminalPanelSettings({ autoHideSeconds: 5, escapeBehavior: "dismiss" }), null);
});
