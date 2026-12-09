import assert from "node:assert/strict";
import { test } from "node:test";
import { describeOutcome, parseLabCheckOutcome } from "../src/core/learning-view.ts";

test("describeOutcome words every outcome kind", () => {
  assert.deepEqual(describeOutcome({ kind: "passed" }), { tone: "success", text: "Verifica superata." });
  assert.equal(describeOutcome({ kind: "failed", reason: "assertion", hint: "Guarda i permessi.", observedExitCode: 1 }).text, "Non ancora. Guarda i permessi.");
  assert.equal(describeOutcome({ kind: "error", message: "timeout" }).tone, "error");
  assert.match(describeOutcome({ kind: "rejected", reason: "non in sola lettura" }).text, /rifiutato: non in sola lettura/);
  assert.deepEqual(describeOutcome({ kind: "unavailable", tool: "ss" }), { tone: "warning", text: "Lo strumento `ss` non è disponibile sul target: la verifica non dice nulla sul tuo lavoro." });
  assert.match(describeOutcome({ kind: "unavailable", tool: null }).text, /Uno strumento richiesto non è disponibile sul target/);
});

test("parseLabCheckOutcome accepts valid outcomes and rejects malformed ones", () => {
  assert.deepEqual(parseLabCheckOutcome({ kind: "passed" }), { kind: "passed" });
  assert.deepEqual(
    parseLabCheckOutcome({ kind: "failed", reason: "exit-code", hint: "h", observedExitCode: 2 }),
    { kind: "failed", reason: "exit-code", hint: "h", observedExitCode: 2 },
  );
  assert.equal(parseLabCheckOutcome({ kind: "failed", hint: 3 }), null);
  assert.deepEqual(parseLabCheckOutcome({ kind: "unavailable", tool: "ss" }), { kind: "unavailable", tool: "ss" });
  assert.deepEqual(parseLabCheckOutcome({ kind: "unavailable", tool: null }), { kind: "unavailable", tool: null });
  assert.equal(parseLabCheckOutcome({ kind: "unavailable", tool: 3 }), null);
  assert.equal(parseLabCheckOutcome({ kind: "nope" }), null);
  assert.equal(parseLabCheckOutcome(null), null);
});
