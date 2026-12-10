import assert from "node:assert/strict";
import { test } from "node:test";
import { appendOutcomeToDraft, describeOutcome, describeOutcomeForChat, parseLabCheckOutcome } from "../src/core/learning-view.ts";
import type { LabCheckOutcome } from "../src/core/lab-checks.ts";

const everyOutcome: LabCheckOutcome[] = [
  { kind: "passed" },
  { kind: "failed", reason: "assertion", hint: "Guarda i permessi.", observedExitCode: 1 },
  { kind: "error", message: "timeout" },
  { kind: "unavailable", tool: "ss" },
  { kind: "unavailable", tool: null },
  { kind: "rejected", reason: "non in sola lettura" },
];

test("describeOutcome words every outcome kind", () => {
  assert.deepEqual(describeOutcome({ kind: "passed" }), { tone: "success", text: "Verifica superata" });
  assert.equal(describeOutcome({ kind: "failed", reason: "assertion", hint: "Guarda i permessi.", observedExitCode: 1 }).text, "Non ancora. Guarda i permessi.");
  assert.equal(describeOutcome({ kind: "error", message: "timeout" }).text, "Verifica non eseguita: timeout");
  assert.match(describeOutcome({ kind: "rejected", reason: "non in sola lettura" }).text, /rifiutato: non in sola lettura/);
  assert.equal(describeOutcome({ kind: "unavailable", tool: "ss" }).text, "Lo strumento «ss» non è disponibile sul target: la verifica non dice nulla sul tuo lavoro");
  assert.match(describeOutcome({ kind: "unavailable", tool: null }).text, /Uno strumento richiesto non è disponibile sul target/);
});

test("describeOutcome tones: only the student's own miss is a warning, the tool and rejection cases are neutral", () => {
  const tones = {
    passed: describeOutcome({ kind: "passed" }).tone,
    failed: describeOutcome({ kind: "failed", reason: "assertion", hint: "h", observedExitCode: 1 }).tone,
    error: describeOutcome({ kind: "error", message: "timeout" }).tone,
    unavailable: describeOutcome({ kind: "unavailable", tool: "ss" }).tone,
    unavailableUnknownTool: describeOutcome({ kind: "unavailable", tool: null }).tone,
    rejected: describeOutcome({ kind: "rejected", reason: "redirection" }).tone,
  };
  assert.deepEqual(tones, {
    passed: "success",
    failed: "warning",
    error: "error",
    unavailable: "info",
    unavailableUnknownTool: "info",
    rejected: "info",
  });
});

test("describeOutcome texts carry no raw markdown", () => {
  for (const outcome of everyOutcome) assert.doesNotMatch(describeOutcome(outcome).text, /`/);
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

test("describeOutcomeForChat is a short sentence that never leaks the hint or expected output", () => {
  const title = "Script eseguibile";
  assert.equal(describeOutcomeForChat(title, { kind: "passed" }), "Ho eseguito la verifica «Script eseguibile»: superata");
  const failed = describeOutcomeForChat(title, { kind: "failed", reason: "assertion", hint: "SEGRETO", observedExitCode: 1 });
  assert.equal(failed, "Ho eseguito la verifica «Script eseguibile»: non ancora superata");
  for (const outcome of [
    { kind: "error", message: "boom" },
    { kind: "unavailable", tool: "ss" },
    { kind: "rejected", reason: "redirection" },
  ] as const) {
    const text = describeOutcomeForChat(title, outcome);
    assert.match(text, /^Ho eseguito la verifica «Script eseguibile», ma /);
    assert.doesNotMatch(text, /boom|redirection/);
  }
});

test("appendOutcomeToDraft fills an empty or blank draft with the outcome line", () => {
  const line = "Ho eseguito la verifica «Script eseguibile»: superata";
  assert.equal(appendOutcomeToDraft("", line), line);
  assert.equal(appendOutcomeToDraft("   \n", line), line);
});

test("appendOutcomeToDraft appends on a new line and never overwrites the student's text", () => {
  const line = "Ho eseguito la verifica «Script eseguibile»: superata";
  assert.equal(appendOutcomeToDraft("Perché non passa?", line), `Perché non passa?\n${line}`);
  assert.equal(appendOutcomeToDraft("Perché non passa?\n", line), `Perché non passa?\n${line}`);
});

test("appendOutcomeToDraft leaves the draft alone when it already ends with the same line", () => {
  const line = "Ho eseguito la verifica «Script eseguibile»: non ancora superata";
  const draft = `Guardo il permesso.\n${line}`;
  assert.equal(appendOutcomeToDraft(draft, line), draft);
  assert.equal(appendOutcomeToDraft(`${draft}\n`, line), `${draft}\n`);
});

test("appendOutcomeToDraft still appends a line that differs from the one at the end", () => {
  const first = "Ho eseguito la verifica «Script eseguibile»: non ancora superata";
  const second = "Ho eseguito la verifica «Script eseguibile»: superata";
  assert.equal(appendOutcomeToDraft(first, second), `${first}\n${second}`);
});
