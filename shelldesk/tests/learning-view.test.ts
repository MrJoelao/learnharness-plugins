import assert from "node:assert/strict";
import { test } from "node:test";
import type { Flashcard } from "../src/core/flashcards.ts";
import { buildFlashcardSavePayload, describeOutcome, parseLabCheckOutcome } from "../src/core/learning-view.ts";

const draft = (id: string): Flashcard => ({
  id, front: `f${id}`, back: `b${id}`, concept: "c", origin: { kind: "manual" }, createdAt: "2026-01-01T00:00:00Z",
});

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

test("buildFlashcardSavePayload keeps included, trims edits and drops empty cards", () => {
  const cards = buildFlashcardSavePayload(
    [draft("1"), draft("2"), draft("3")],
    [
      { front: "  nuova domanda ", back: " risposta ", include: true },
      { front: "x", back: "y", include: false },
      { front: "   ", back: "y", include: true },
    ],
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.id, "1");
  assert.equal(cards[0]?.front, "nuova domanda");
  assert.equal(cards[0]?.back, "risposta");
});
