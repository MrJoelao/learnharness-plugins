import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateTabLayout } from "../src/core/pdf-tab-layout.ts";

test("keeps full-size tabs separated while there is room", () => {
  assert.deepEqual(calculateTabLayout(1_000, 4, 0), {
    width: 220,
    gap: 4,
    overlap: 0,
  });
});

test("reduces the gap before shrinking tab width", () => {
  assert.deepEqual(calculateTabLayout(880, 4, 0), {
    width: 220,
    gap: 0,
    overlap: 0,
  });
  assert.deepEqual(calculateTabLayout(700, 4, 0), {
    width: 175,
    gap: 0,
    overlap: 0,
  });
});

test("starts overlapping only below the minimum readable width", () => {
  assert.deepEqual(calculateTabLayout(384, 4, 0), {
    width: 96,
    gap: 0,
    overlap: 0,
  });
  assert.deepEqual(calculateTabLayout(360, 4, 0), {
    width: 96,
    gap: 0,
    overlap: 8,
  });
});

test("preserves a full slot for the selected tab while the others overlap", () => {
  assert.deepEqual(calculateTabLayout(800, 10, 4), {
    width: 96,
    gap: 0,
    overlap: 16,
  });
});
