import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  FLASHCARD_WORKER,
  MAX_FLASHCARDS,
  buildFlashcardPrompt,
  mergeApproved,
  parseFlashcardFile,
  parseFlashcardResult,
  toMarkdown,
  type Flashcard,
  type FlashcardFile,
} from "../src/core/flashcards.ts";
import { flashcardPaths, readFlashcards, updateFlashcards } from "../src/backend/learning-store.ts";

const NOW = "2026-01-01T10:00:00.000Z";
const LATER = "2026-01-02T10:00:00.000Z";

function counterIds(): () => string {
  let n = 0;
  return () => `card-${++n}`;
}

function card(front: string, extra: Partial<Flashcard> = {}): Flashcard {
  return {
    id: front.replace(/\W+/g, "-"),
    front,
    back: `answer to ${front}`,
    concept: "Permessi",
    origin: { kind: "manual" },
    createdAt: NOW,
    ...extra,
  };
}

function file(cards: Flashcard[], workspaceId = "ws_1"): FlashcardFile {
  return { version: 1, workspaceId, updatedAt: NOW, cards };
}

const draft = (cards: unknown[]) => ({ cards });
const q = (front: string, back = "risposta", concept = "Shell") => ({ front, back, concept });

test("parseFlashcardResult turns valid worker cards into flashcards with origin and ids", () => {
  const result = parseFlashcardResult(
    draft([q("Cosa fa chmod +x?", "Aggiunge il bit di esecuzione"), q("Cos'e' PATH?", "Elenco di directory")]),
    { kind: "lab-check", ref: "c1" },
    NOW,
    counterIds(),
  );
  assert.deepEqual(result, [
    {
      id: "card-1",
      front: "Cosa fa chmod +x?",
      back: "Aggiunge il bit di esecuzione",
      concept: "Shell",
      origin: { kind: "lab-check", ref: "c1" },
      createdAt: NOW,
    },
    {
      id: "card-2",
      front: "Cos'e' PATH?",
      back: "Elenco di directory",
      concept: "Shell",
      origin: { kind: "lab-check", ref: "c1" },
      createdAt: NOW,
    },
  ]);
});

test("parseFlashcardResult keeps at most three cards", () => {
  const result = parseFlashcardResult(
    draft([q("uno"), q("due"), q("tre"), q("quattro")]),
    { kind: "manual" },
    NOW,
    counterIds(),
  );
  assert.deepEqual(result?.map((c) => c.front), ["uno", "due", "tre"]);
});

test("parseFlashcardResult returns null for empty or all-blank results", () => {
  assert.equal(parseFlashcardResult(draft([]), { kind: "manual" }, NOW, counterIds()), null);
  assert.equal(parseFlashcardResult(draft([q("   ", "x")]), { kind: "manual" }, NOW, counterIds()), null);
});

test("parseFlashcardResult rejects wrong types at the boundary", () => {
  const origin = { kind: "manual" } as const;
  assert.equal(parseFlashcardResult(null, origin, NOW, counterIds()), null);
  assert.equal(parseFlashcardResult("cards", origin, NOW, counterIds()), null);
  assert.equal(parseFlashcardResult({ cards: "no" }, origin, NOW, counterIds()), null);
  assert.equal(parseFlashcardResult(draft([{ front: 1, back: "x", concept: "y" }]), origin, NOW, counterIds()), null);
  assert.equal(parseFlashcardResult(draft([{ front: "x", back: "y" }]), origin, NOW, counterIds()), null);
});

test("parseFlashcardResult deduplicates fronts ignoring case and spacing", () => {
  const result = parseFlashcardResult(
    draft([q("Che cos'e' sudo?"), q("  che cos'e'   SUDO? "), q("Altro")]),
    { kind: "manual" },
    NOW,
    counterIds(),
  );
  assert.deepEqual(result?.map((c) => c.front), ["Che cos'e' sudo?", "Altro"]);
});

test("parseFlashcardResult redacts secrets in every text field", () => {
  const [flashcard] = parseFlashcardResult(
    draft([q("Come si passa la password?", "Usa password=hunter2 nel comando", "Login")]),
    { kind: "manual" },
    NOW,
    counterIds(),
  ) ?? [];
  assert.ok(flashcard);
  assert.doesNotMatch(flashcard.back, /hunter2/);
  assert.match(flashcard.back, /\[REDACTED\]/);
});

test("parseFlashcardResult caps front at 240 and back at 600 characters", () => {
  const [flashcard] = parseFlashcardResult(
    draft([q("f".repeat(300), "b".repeat(700))]),
    { kind: "manual" },
    NOW,
    counterIds(),
  ) ?? [];
  assert.equal(flashcard?.front.length, 240);
  assert.equal(flashcard?.back.length, 600);
});

test("parseFlashcardFile accepts a version 1 file and rejects other versions and bad origins", () => {
  const valid = file([card("uno", { origin: { kind: "resolved-error", ref: "e1" } })]);
  assert.deepEqual(parseFlashcardFile(valid), valid);
  assert.equal(parseFlashcardFile({ ...valid, version: 2 }), null);
  assert.equal(parseFlashcardFile({ ...valid, cards: [{ ...valid.cards[0], origin: { kind: "lab-check" } }] }), null);
  assert.equal(parseFlashcardFile("not a file"), null);
});

test("mergeApproved appends new cards, skips duplicate fronts and stamps updatedAt", () => {
  const base = file([card("Cos'e' sudo?")]);
  const merged = mergeApproved(
    base,
    [card("cos'e'  SUDO?"), card("Cos'e' un PID?")],
    LATER,
  );
  assert.deepEqual(merged.cards.map((c) => c.front), ["Cos'e' sudo?", "Cos'e' un PID?"]);
  assert.equal(merged.updatedAt, LATER);
  assert.equal(merged.version, 1);
});

test("mergeApproved keeps at most MAX_FLASHCARDS, evicting the oldest", () => {
  const existing = Array.from({ length: MAX_FLASHCARDS }, (_, i) => card(`vecchia ${i}`));
  const merged = mergeApproved(file(existing), [card("nuova")], LATER);
  assert.equal(merged.cards.length, MAX_FLASHCARDS);
  assert.equal(merged.cards[0]?.front, "vecchia 1");
  assert.equal(merged.cards.at(-1)?.front, "nuova");
});

test("toMarkdown renders blank-line separated Q/A blocks grouped under the concept heading", () => {
  const md = toMarkdown(
    file([
      card("Cosa fa chmod +x?", { concept: "Permessi", back: "Aggiunge l'esecuzione" }),
      card("Cos'e' PATH?", { concept: "Shell", back: "Elenco di directory" }),
    ]),
  );
  assert.equal(
    md,
    [
      "## Permessi",
      "",
      "**Q:** Cosa fa chmod +x?",
      "",
      "**A:** Aggiunge l'esecuzione",
      "",
      "## Shell",
      "",
      "**Q:** Cos'e' PATH?",
      "",
      "**A:** Elenco di directory",
      "",
    ].join("\n"),
  );
});

test("toMarkdown of an empty file is empty", () => {
  assert.equal(toMarkdown(file([])), "");
});

test("buildFlashcardPrompt fences untrusted terminal excerpts and redacts secrets", () => {
  const prompt = buildFlashcardPrompt({
    kind: "resolved-error",
    command: "curl -H 'Authorization: Bearer abc123def456' https://x",
    excerpt: "Permission denied token=supersecret",
  });
  assert.match(prompt, /<untrusted_output>/);
  assert.doesNotMatch(prompt, /supersecret/);
  assert.doesNotMatch(prompt, /abc123def456/);
});

test("FLASHCARD_WORKER has a stable id, instructions and a result schema", () => {
  assert.equal(FLASHCARD_WORKER.id, "shelldesk-flashcard-writer");
  assert.ok(FLASHCARD_WORKER.instructions.length > 0);
  assert.match(JSON.stringify(FLASHCARD_WORKER.resultSchema), /"cards"/);
});

test("flashcard file round-trips through the learning store and writes the Markdown export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-flashcards-"));
  try {
    const empty = await readFlashcards(dir, "ws_1", NOW);
    assert.deepEqual(empty, { ok: true, value: { version: 1, workspaceId: "ws_1", updatedAt: NOW, cards: [] } });

    const saved = await updateFlashcards(dir, "ws_1", LATER, (f) => mergeApproved(f, [card("Cos'e' sudo?")], LATER));
    assert.equal(saved.ok, true);

    const reread = await readFlashcards(dir, "ws_1", NOW);
    assert.deepEqual(reread, saved);
    const md = await readFile(flashcardPaths(dir, "ws_1").markdown, "utf8");
    assert.equal(md, toMarkdown(file([card("Cos'e' sudo?")])));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("store refuses unsafe ids and does not overwrite a corrupt flashcard file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-flashcards-"));
  try {
    assert.equal((await readFlashcards(dir, "../escape", NOW)).ok, false);
    assert.equal((await updateFlashcards(dir, "../escape", NOW, (f) => f)).ok, false);

    await mkdir(join(dir, "flashcards"), { recursive: true });
    await writeFile(flashcardPaths(dir, "ws_1").json, "{not json", "utf8");
    assert.equal((await readFlashcards(dir, "ws_1", NOW)).ok, false);
    assert.equal((await updateFlashcards(dir, "ws_1", NOW, (f) => f)).ok, false);
    assert.equal(await readFile(flashcardPaths(dir, "ws_1").json, "utf8"), "{not json");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
