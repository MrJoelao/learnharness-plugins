import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getTerminalBubblePosition,
  nearestTerminalBubbleCorner,
} from "../src/core/terminal-bubble-position.ts";

const bounds = { left: 10, top: 20, width: 800, height: 600 };

test("terminal bubble position uses each workspace corner with an even inset", () => {
  assert.deepEqual(getTerminalBubblePosition("top-left", bounds), { x: 52, y: 62 });
  assert.deepEqual(getTerminalBubblePosition("top-right", bounds), { x: 768, y: 62 });
  assert.deepEqual(getTerminalBubblePosition("bottom-left", bounds), { x: 52, y: 578 });
  assert.deepEqual(getTerminalBubblePosition("bottom-right", bounds), { x: 768, y: 578 });
});

test("terminal bubble snaps to the closest corner", () => {
  assert.equal(nearestTerminalBubbleCorner({ x: 90, y: 80 }, bounds), "top-left");
  assert.equal(nearestTerminalBubbleCorner({ x: 760, y: 560 }, bounds), "bottom-right");
});

test("terminal bubble stays within a workspace smaller than its standard inset", () => {
  assert.deepEqual(getTerminalBubblePosition("top-left", { left: 5, top: 7, width: 30, height: 30 }), {
    x: 20,
    y: 22,
  });
});
