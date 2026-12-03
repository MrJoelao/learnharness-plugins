import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const MAC_CLOSED = 'html.lh-electron[data-lh-platform="darwin"]:has(aside.sidebar-motion[aria-hidden="true"]) .lh-root';

async function readRules(): Promise<{ selector: string; body: string }[]> {
  const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  return [...styles.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
}

test("window drag areas exist only where the macOS lights overlap a closed sidebar", async () => {
  const dragging = (await readRules()).filter((rule) => /-webkit-app-region:\s*drag/.test(rule.body));

  // A drag area anywhere else (e.g. the floating terminal header) moves the whole window.
  assert.deepEqual(dragging.map((rule) => rule.selector.replace(`${MAC_CLOSED} `, "")), [
    ".cm-status-bar",
    ".cm-status-bar[hidden] ~ .slp-workspace-area:has(> .slp-connection-manager)::before",
  ]);
  assert.ok(dragging.every((rule) => rule.selector.startsWith(`${MAC_CLOSED} `)));
});

test("every top-left surface reserves the zoom-adjusted traffic-light space", async () => {
  const rules = await readRules();
  const bodyOf = (suffix: string): string =>
    rules.find((rule) => rule.selector === `${MAC_CLOSED}${suffix}`)?.body ?? "";

  assert.match(bodyOf(""), /--slp-lights-width:[^;]*\/ var\(--lh-zoom/);
  for (const suffix of [
    " .cm-status-bar",
    " .slp-pdf-workspace.slp-pdf-fullscreen .slp-pdf-tabbar",
    " .slp-assistant-panel.slp-assistant-fullscreen .slp-assistant-toolbar",
    ' .slp-terminal-panel[data-state="fullscreen"] .slp-tp-toolbar',
  ]) {
    assert.match(bodyOf(suffix), /padding-left:\s*calc\(12px \+ var\(--slp-lights-width\)\)/, suffix);
  }
});
