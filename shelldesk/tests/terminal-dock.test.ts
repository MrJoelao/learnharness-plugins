import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TERMINAL_DOCKS,
  getTerminalDockOrigin,
  nearestTerminalDock,
  terminalPanelSize,
  terminalPillSize,
} from "../src/core/terminal-dock.ts";

const bounds = { left: 100, top: 50, width: 1000, height: 700 };
const pill = terminalPillSize(bounds);
const panel = terminalPanelSize(bounds);

test("sizes are capped and shrink in small workspaces", () => {
  assert.deepEqual(pill, { width: 280, height: 44 });
  assert.deepEqual(panel, { width: 640, height: 400 });
  const small = { left: 0, top: 0, width: 200, height: 200 };
  assert.deepEqual(terminalPillSize(small), { width: 152, height: 44 });
  assert.deepEqual(terminalPanelSize(small), { width: 152, height: 152 });
});

test("pill origins sit inside the workspace with an even inset", () => {
  assert.deepEqual(getTerminalDockOrigin("top-left", bounds, pill), { x: 124, y: 74 });
  assert.deepEqual(getTerminalDockOrigin("top-center", bounds, pill), { x: 460, y: 74 });
  assert.deepEqual(getTerminalDockOrigin("top-right", bounds, pill), { x: 796, y: 74 });
  assert.deepEqual(getTerminalDockOrigin("bottom-left", bounds, pill), { x: 124, y: 682 });
  assert.deepEqual(getTerminalDockOrigin("bottom-center", bounds, pill), { x: 460, y: 682 });
  assert.deepEqual(getTerminalDockOrigin("bottom-right", bounds, pill), { x: 796, y: 682 });
});

test("a docked panel stays fully inside the workspace and shares the pill's anchored edges", () => {
  for (const dock of TERMINAL_DOCKS) {
    const p = getTerminalDockOrigin(dock, bounds, pill);
    const o = getTerminalDockOrigin(dock, bounds, panel);
    assert.ok(o.x >= bounds.left && o.x + panel.width <= bounds.left + bounds.width, dock);
    assert.ok(o.y >= bounds.top && o.y + panel.height <= bounds.top + bounds.height, dock);
    if (dock.endsWith("left")) assert.equal(o.x, p.x);
    if (dock.endsWith("right")) assert.equal(o.x + panel.width, p.x + pill.width);
    if (dock.startsWith("top")) assert.equal(o.y, p.y);
    if (dock.startsWith("bottom")) assert.equal(o.y + panel.height, p.y + pill.height);
  }
});

test("a dragged element snaps to the nearest dock", () => {
  for (const size of [pill, panel]) {
    for (const dock of TERMINAL_DOCKS) {
      const o = getTerminalDockOrigin(dock, bounds, size);
      assert.equal(nearestTerminalDock({ x: o.x + size.width / 2 + 8, y: o.y + size.height / 2 - 8 }, bounds, size), dock);
    }
  }
});
