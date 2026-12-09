import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyReadOnlyCommand, evaluateLabCheck, parseLabCheck } from "../src/core/lab-checks.ts";
import { getScenario, LAB_SCENARIOS, SANDBOX_IMAGES } from "../src/core/lab-scenarios.ts";

// The literal fix of each scenario: no hint, objective or check text may contain it.
const FIXES: Record<string, readonly string[]> = {
  "wrong-permission": ["chmod"],
  "service-port": ["PORT=8080", "kill"],
  "broken-path-env": ["ln -s", "bni"],
  "hostname-resolution": ["10.0.0.5\tdb.lab", "10.0.0.5 db.lab", "vi /etc/hosts"],
};

test("the catalog has the four scenarios with unique ids", () => {
  assert.deepEqual(
    LAB_SCENARIOS.map((scenario) => scenario.id),
    ["wrong-permission", "service-port", "broken-path-env", "hostname-resolution"],
  );
});

test("getScenario finds catalog entries and rejects anything else", () => {
  for (const scenario of LAB_SCENARIOS) assert.equal(getScenario(scenario.id), scenario);
  for (const bad of ["", "WRONG-PERMISSION", "wrong-permission ", "__proto__", "toString"]) {
    assert.equal(getScenario(bad), null);
  }
});

for (const scenario of LAB_SCENARIOS) {
  test(`${scenario.id}: image is allowlisted and the check survives the boundary parser`, () => {
    assert.ok(SANDBOX_IMAGES.includes(scenario.image));
    assert.deepEqual(parseLabCheck(scenario.check), scenario.check);
    assert.equal(scenario.check.sourceRef?.kind, "scenario");
  });

  test(`${scenario.id}: verification command is read-only`, () => {
    assert.deepEqual(classifyReadOnlyCommand(scenario.check.verificationCommand), { kind: "read-only" });
  });

  test(`${scenario.id}: three progressive hints that never give the fix`, () => {
    assert.equal(scenario.hints.length, 3);
    assert.equal(new Set(scenario.hints).size, 3);
    const fixes = FIXES[scenario.id];
    assert.ok(fixes, "every scenario has a fix table entry");
    const texts = [...scenario.hints, scenario.objective, scenario.check.hint, scenario.check.objective];
    for (const value of texts) {
      assert.ok(value.trim().length > 0);
      for (const fix of fixes) assert.ok(!value.includes(fix), `"${fix}" leaked in: ${value}`);
    }
  });

  test(`${scenario.id}: setup script is constant, offline and fails fast`, () => {
    assert.match(scenario.setupScript, /^set -eu\n/);
    assert.doesNotMatch(scenario.setupScript, /\b(apk|curl|wget|docker|RANDOM|date)\b/);
  });
}

test("the unfixed state fails each check and the fixed state passes it", () => {
  const observed: Record<string, { broken: string; fixed: string }> = {
    "service-port": {
      broken: "tcp        0      0 :::8081                 :::*                    LISTEN      \n",
      fixed: "tcp        0      0 :::8080                 :::*                    LISTEN      \n",
    },
    "hostname-resolution": { broken: "10.0.0.99         db.lab  db.lab\n", fixed: "10.0.0.5          db.lab  db.lab\n" },
  };
  for (const scenario of LAB_SCENARIOS) {
    const sample = observed[scenario.id];
    const broken = sample ? { exitCode: 0, stdout: sample.broken, stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
    const fixed = { exitCode: 0, stdout: sample?.fixed ?? "", stderr: "" };
    assert.equal(evaluateLabCheck(scenario.check, broken).kind, "failed", scenario.id);
    assert.equal(evaluateLabCheck(scenario.check, fixed).kind, "passed", scenario.id);
  }
});
