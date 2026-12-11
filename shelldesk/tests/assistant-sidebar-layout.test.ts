import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const mainPath = new URL("../src/main.ts", import.meta.url);
const assistantPath = new URL("../src/ui/assistant/index.ts", import.meta.url);
const stylesPath = new URL("../src/styles.css", import.meta.url);

test("assistant drawer can close from its header and reopen beside the PDF action", async () => {
  const [main, assistant, styles] = await Promise.all([
    readFile(mainPath, "utf8"),
    readFile(assistantPath, "utf8"),
    readFile(stylesPath, "utf8"),
  ]);

  assert.match(main, /assistantContainer\.className = "slp-assistant-area slp-assistant-drawer"/);
  assert.match(main, /createElement\("textarea"\)/);
  assert.match(main, /editor\.maxLength = 5_000/);
  assert.match(main, /key: "terminalAutoHideSeconds"/);
  assert.match(main, /key: "terminalEscapeBehavior"/);
  assert.doesNotMatch(assistant, /Contesto che verrà inviato/);
  assert.doesNotMatch(assistant, /L’assistente può solo spiegare e proporre/);
  assert.match(main, /assistantOpen/);
  assert.match(main, /slp-assistant-open-btn/);
  assert.match(assistant, /slp-assistant-toolbar/);
  assert.match(assistant, /slp-assistant-close/);
  assert.match(styles, /\.slp-assistant-drawer\.is-collapsed/);
  assert.match(styles, /\.slp-assistant-open-btn\[hidden\]/);
  assert.match(styles, /\.lh-root \.slp-assistant-drawer\s*\{[^}]*flex:\s*0 0 400px;[^}]*background:\s*var\(--card\);[^}]*border-left:\s*1px solid var\(--border\);/s);
  assert.match(styles, /\.lh-root\.shelldesk-settings-root \.slp-settings-prompt-editor\s*\{[^}]*min-height:\s*240px;/s);
  assert.match(styles, /\.lh-root \.slp-workspace-splitter\s*\{[^}]*flex:\s*0 0 16px;[^}]*margin-left:\s*-8px;[^}]*margin-right:\s*-8px;[^}]*cursor:\s*col-resize;/s);
  assert.match(assistant, /dictationButton\.innerHTML\s*=\s*'<svg width="16" height="16"/);
  assert.match(assistant, /slp-assistant-clear/);
  assert.match(assistant, /dictationHost\.style\.display = "none"/);
  assert.match(assistant, /mountDictation\(dictationHost,/);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-composer-surface[^}]*box-shadow:\s*none;/);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-composer-surface:hover[^}]*box-shadow:\s*none;/);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-composer-surface:focus-within[^}]*box-shadow:\s*none;/);
  assert.match(styles, /\.lh-root \.slp-assistant-message\s*\{[^}]*font-size:\s*var\(--text-sm, 12\.5px\);[^}]*line-height:\s*1\.5;/s);
  assert.match(styles, /\.lh-root \.slp-assistant-markdown \.lh-prose\s*\{[^}]*font-size:\s*var\(--text-sm, 12\.5px\);[^}]*line-height:\s*1\.5;/s);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-composer-chip\s*\{[^}]*font-family:\s*var\(--font-mono, monospace\);[^}]*font-size:\s*var\(--text-xs, 11px\);/s);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-btn-model \.copilot-chip-label,\s*\.lh-root \.slp-assistant-panel \.copilot-btn-thinking \.copilot-chip-label,\s*\.lh-root \.slp-assistant-panel \.copilot-btn-context \.copilot-chip-label\s*\{[^}]*font-family:\s*var\(--font-mono, monospace\);[^}]*font-size:\s*var\(--text-xs, 11px\);/s);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-composer-input\s*\{[^}]*font-family:\s*var\(--font-mono, monospace\);/s);
  assert.match(styles, /\.lh-root \.slp-assistant-panel \.copilot-composer-input::placeholder\s*\{[^}]*font-family:\s*var\(--font-mono, monospace\);[^}]*font-size:\s*var\(--text-sm, 12\.5px\);/s);

  assert.match(assistant, /composerFooter\.append\(modelHost, thinkingHost, modeHost\);/);
  assert.match(assistant, /role", "tooltip"/);
  assert.match(assistant, /toolbar\.append\(toolbarStart, fullscreenButton, closeButton\);/);
  assert.match(assistant, /toolbarActions\.append\(newChatButton, clearButton, historyButton, contextHost\);/);
  assert.doesNotMatch(assistant, /contextBadge/);
  assert.match(styles, /\.slp-assistant-panel\.slp-assistant-fullscreen:not\(\.slp-exiting-fullscreen\) \.slp-assistant-more\s*\{[^}]*visibility:\s*hidden;/s);
  assert.match(styles, /\.lh-root \.slp-assistant-mode-icon\s*\{[^}]*transition:[^}]*rotate[^}]*scale/s);
});
