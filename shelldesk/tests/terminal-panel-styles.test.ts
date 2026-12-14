import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const stylesPath = new URL("../src/styles.css", import.meta.url);
const terminalPanelPath = new URL("../src/ui/terminal-panel/index.ts", import.meta.url);

test("xterm character measurement text stays hidden", async () => {
  const styles = await readFile(stylesPath, "utf8");

  assert.match(
    styles,
    /\.lh-root \.slp-tp-xterm \.xterm-char-measure-element\s*\{[^}]*visibility:\s*hidden;[^}]*left:\s*-9999em;/s,
  );
});

test("minimized terminal bubble can move and restores from its current corner", async () => {
  const [styles, panel] = await Promise.all([
    readFile(stylesPath, "utf8"),
    readFile(terminalPanelPath, "utf8"),
  ]);

  assert.match(styles, /\.lh-root \.slp-terminal-panel\[data-state="minimized"\]\s*\{[^}]*display:\s*none;/s);
  assert.match(styles, /\.lh-root \.slp-terminal-minimized\s*\{[^}]*left:\s*var\(--slp-bubble-x/);
  assert.match(styles, /\.lh-root \.slp-terminal-minimized\s*\{[^}]*top:\s*var\(--slp-bubble-y/);
  assert.match(styles, /\.lh-root \.slp-terminal-panel\[data-state="minimizing"\]\s*\{[^}]*left:\s*var\(--slp-bubble-x/);
  assert.match(styles, /\.lh-root \.slp-terminal-panel\[data-state="restoring"\]\s*\{[^}]*top:\s*var\(--slp-bubble-y/);
  assert.match(styles, /\.lh-root \.slp-terminal-bubble\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*border-radius:\s*var\(--lh-radius-pill, 9999px\);/s);
  assert.match(styles, /@keyframes slp-terminal-bubble-enter/);
  assert.match(styles, /width 0\.24s cubic-bezier\(0\.16, 1, 0\.3, 1\)/);
  assert.match(styles, /animation: slp-terminal-bubble-enter 0\.18s/);
  assert.match(styles, /\.lh-root \.slp-terminal-panel\[data-state="minimizing"\]\s*\{[^}]*width:\s*44px;[^}]*border-radius:\s*var\(--lh-radius-pill, 22px\);/s);
  assert.doesNotMatch(styles, /\.lh-root \.slp-terminal-panel\[data-state="minimizing"\]\s*\{[^}]*opacity:\s*0;/s);
  assert.match(styles, /\.lh-root \.slp-terminal-panel\[data-state="restoring"\]\s*\{/);
  const minimizeTransition = panel.match(/panel\.setAttribute\("data-state", "minimizing"\);([\s\S]*?)watchPanelTransition/)?.[1] ?? "";
  assert.match(minimizeTransition, /void panel\.offsetWidth;/);
  assert.match(minimizeTransition, /panel\.style\.removeProperty\("left"\)/);
  const closeHandler = panel.match(/btnClose\.addEventListener\("click", \(e\) => \{[\s\S]*?\n  \}\);/)?.[0] ?? "";
  assert.match(closeHandler, /setState\("minimized"\)/);
  assert.doesNotMatch(closeHandler, /dispose\(\)/);
  assert.match(panel, /bubbleButton\.addEventListener\("click", \(event\) => \{/);
  assert.match(panel, /let bubbleCorner: TerminalBubbleCorner = "bottom-left"/);
  assert.match(panel, /nearestTerminalBubbleCorner\(/);
  assert.match(panel, /bubblePressReady = true/);
  assert.match(panel, /bubbleButton\.classList\.add\("is-press-ready"\)/);
  assert.match(styles, /\.lh-root \.slp-terminal-bubble\.is-press-ready\s*\{[^}]*transform:\s*scale\(0\.93\)/s);
  assert.ok(panel.includes("}, 180);"));
  assert.match(panel, /data !== "\\u001b"/);
  assert.doesNotMatch(panel, /data\.includes\("\\u001b"\)/);
  assert.match(panel, /panelSettings\.escapeBehavior === "terminal"/);
  assert.match(panel, /scheduleAutoHide\(\)/);
  assert.match(panel, /canHandleEscape\(now, lastEscapeAt\)/);
});
