/** Pure view logic for the learning UI: outcome wording, event parsing, flashcard save payload. */
import { MAX_BACK, MAX_FRONT, type Flashcard } from "./flashcards.ts";
import type { LabCheckOutcome } from "./lab-checks.ts";

export type Reply<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface OutcomeView {
  tone: "success" | "error" | "warning";
  text: string;
}

export function describeOutcome(outcome: LabCheckOutcome): OutcomeView {
  switch (outcome.kind) {
    case "passed":
      return { tone: "success", text: "Verifica superata." };
    case "failed":
      return { tone: "warning", text: `Non ancora. ${outcome.hint}`.trim() };
    case "error":
      return { tone: "error", text: `Verifica non eseguita: ${outcome.message}` };
    case "unavailable": {
      const tool = outcome.tool ? `Lo strumento \`${outcome.tool}\` non è disponibile` : "Uno strumento richiesto non è disponibile";
      return { tone: "warning", text: `${tool} sul target: la verifica non dice nulla sul tuo lavoro.` };
    }
    case "rejected":
      return { tone: "error", text: `Comando di verifica rifiutato: ${outcome.reason}` };
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/** Boundary parser for outcomes that arrive through notifications. */
export function parseLabCheckOutcome(raw: unknown): LabCheckOutcome | null {
  if (typeof raw !== "object" || raw === null || !("kind" in raw)) return null;
  switch (raw.kind) {
    case "passed":
      return { kind: "passed" };
    case "failed":
      return "hint" in raw && typeof raw.hint === "string" && "observedExitCode" in raw && typeof raw.observedExitCode === "number"
        ? { kind: "failed", reason: "reason" in raw && raw.reason === "exit-code" ? "exit-code" : "assertion", hint: raw.hint, observedExitCode: raw.observedExitCode }
        : null;
    case "error":
      return "message" in raw && typeof raw.message === "string" ? { kind: "error", message: raw.message } : null;
    case "unavailable":
      return "tool" in raw && (raw.tool === null || typeof raw.tool === "string") ? { kind: "unavailable", tool: raw.tool } : null;
    case "rejected":
      return "reason" in raw && typeof raw.reason === "string" ? { kind: "rejected", reason: raw.reason } : null;
    default:
      return null;
  }
}

export const PROPOSE_LAB_CHECK_PROMPT =
  "Proponimi una sfida pratica da fare nel terminale su quanto stiamo studiando (PDF attivo e output del terminale). " +
  "Usa lo strumento propose_lab_check con un obiettivo chiaro, un solo comando di verifica in sola lettura e un suggerimento che non riveli la soluzione.";

export interface CardEdit {
  front: string;
  back: string;
  include: boolean;
}

/** Cards to save: only included ones, edited text trimmed and capped, empty cards dropped. */
export function buildFlashcardSavePayload(drafts: readonly Flashcard[], edits: readonly CardEdit[]): Flashcard[] {
  const cards: Flashcard[] = [];
  drafts.forEach((draft, index) => {
    const edit = edits[index];
    if (!edit?.include) return;
    const front = edit.front.trim().slice(0, MAX_FRONT);
    const back = edit.back.trim().slice(0, MAX_BACK);
    if (front && back) cards.push({ ...draft, front, back });
  });
  return cards;
}
