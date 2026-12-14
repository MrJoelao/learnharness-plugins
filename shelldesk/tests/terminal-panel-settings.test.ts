import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_TERMINAL_PANEL_SETTINGS,
  parseTerminalPanelSettings,
} from "../src/core/terminal-panel-settings.ts";

test("terminal preferences default an omitted setting", () => {
  assert.deepEqual(parseTerminalPanelSettings({}), DEFAULT_TERMINAL_PANEL_SETTINGS);
});

test("terminal preferences drop the removed auto-hide timeout from older saves", () => {
  assert.deepEqual(parseTerminalPanelSettings({ autoHideSeconds: 30, escapeBehavior: "collapse" }), {
    escapeBehavior: "collapse",
  });
});

test("terminal preferences reject an invalid Escape behavior", () => {
  assert.equal(parseTerminalPanelSettings({ escapeBehavior: "dismiss" }), null);
  assert.equal(parseTerminalPanelSettings(null), null);
});
