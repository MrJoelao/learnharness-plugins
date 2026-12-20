import assert from "node:assert/strict";
import test from "node:test";

// Opt-in: proves the runner writes evidence before teardown when a plugin test fails.
test("deliberate failure (LH_HARNESS_SELFTEST_FAIL=1)", { skip: process.env.LH_HARNESS_SELFTEST_FAIL !== "1" }, () => {
  assert.fail("selftest: this failure is intentional");
});
