/** Pure view logic for the lab check cards: outcome wording and event parsing. */
import type { LabCheckOutcome } from "./lab-checks.ts";

export type Reply<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface OutcomeView {
  /** `warning` is the student's own miss; `info` says nothing about their work; `pending` is a run in progress. */
  tone: "success" | "error" | "warning" | "info" | "pending";
  text: string;
}

export function describeOutcome(outcome: LabCheckOutcome): OutcomeView {
  switch (outcome.kind) {
    case "passed":
      return { tone: "success", text: "Verifica superata" };
    case "failed":
      return { tone: "warning", text: `Non ancora. ${outcome.hint}`.trim() };
    case "error":
      return { tone: "error", text: `Verifica non eseguita: ${outcome.message}` };
    case "unavailable": {
      const tool = outcome.tool ? `Lo strumento «${outcome.tool}» non è disponibile` : "Uno strumento richiesto non è disponibile";
      return { tone: "info", text: `${tool} sul target: la verifica non dice nulla sul tuo lavoro` };
    }
    case "rejected":
      return { tone: "info", text: `Comando di verifica rifiutato: ${outcome.reason}` };
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/** The visible message the student sends after running a check; never carries the expected output. */
export function describeOutcomeForChat(title: string, outcome: LabCheckOutcome): string {
  const head = `Ho eseguito la verifica «${title}»`;
  switch (outcome.kind) {
    case "passed":
      return `${head}: superata`;
    case "failed":
      return `${head}: non ancora superata`;
    case "error":
      return `${head}, ma non è stato possibile eseguirla`;
    case "unavailable":
      return `${head}, ma uno strumento richiesto non è disponibile sul target`;
    case "rejected":
      return `${head}, ma il comando di verifica è stato rifiutato`;
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/** Prefills an outcome line into the student's draft; never overwrites what they typed or repeats the line just below itself. */
export function appendOutcomeToDraft(draft: string, line: string): string {
  if (draft.trim() === "") return line;
  const lastLine = draft.trimEnd().split("\n").at(-1);
  if (lastLine === line) return draft;
  return draft.endsWith("\n") ? `${draft}${line}` : `${draft}\n${line}`;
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
