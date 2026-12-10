export type FailureOrigin = "generation" | "send-rejected" | "catalog" | "session-init" | "no-model";

export type FailureKind =
  | "rate-limit"
  | "billing"
  | "auth"
  | "network"
  | "model-unavailable"
  | "context-too-long"
  | "backend-interrupted"
  | "user-stopped"
  | "empty-response"
  | "catalog-unavailable"
  | "session-unavailable"
  | "no-model"
  | "request-rejected"
  | "unknown";

export interface FailureInput {
  origin: FailureOrigin;
  /** Snapshot status for a generation failure. */
  status?: "error" | "interrupted";
  error?: string;
  /** The student pressed Stop (or Esc) during this run. */
  userStopped?: boolean;
  /** The failed answer carried no text at all. */
  emptyText?: boolean;
}

export interface ClassifiedFailure {
  kind: FailureKind;
  title: string;
  hint: string;
  /** Raw message from the backend; empty when there is none. */
  detail: string;
  retryable: boolean;
  /** Prevents sending until resolved. */
  blocking: boolean;
  tone: "error" | "warning";
}

interface KindCopy {
  title: string;
  hint: string;
  retryable: boolean;
  tone?: "warning";
}

const COPY: Record<FailureKind, KindCopy> = {
  "rate-limit": {
    title: "Limite di richieste del provider",
    hint: "Attendi qualche istante e riprova, oppure scegli un altro modello.",
    retryable: true,
    tone: "warning",
  },
  billing: {
    title: "Credito o piano del provider esaurito",
    hint: "Verifica il credito o il piano nell’account del provider, poi riprova.",
    retryable: false,
  },
  auth: {
    title: "Chiave o accesso al provider non validi",
    hint: "Controlla la chiave del provider nelle impostazioni di LearnHarness.",
    retryable: false,
  },
  network: {
    title: "Connessione al modello non riuscita",
    hint: "Controlla la connessione e riprova.",
    retryable: true,
  },
  "model-unavailable": {
    title: "Modello non disponibile",
    hint: "Il modello non risponde in questo momento: riprova o scegline un altro.",
    retryable: true,
  },
  "context-too-long": {
    title: "Conversazione troppo lunga per il modello",
    hint: "Cancella la chat o scegli un modello con più contesto.",
    retryable: false,
  },
  "backend-interrupted": {
    title: "Risposta interrotta: il backend si è riavviato",
    hint: "Riprova per ottenere la risposta completa.",
    retryable: true,
  },
  "user-stopped": {
    title: "Interrotta da te",
    hint: "",
    retryable: true,
  },
  "empty-response": {
    title: "Il modello non ha restituito alcun testo",
    hint: "Riprova oppure scegli un altro modello.",
    retryable: true,
  },
  "catalog-unavailable": {
    title: "Catalogo modelli non disponibile",
    hint: "Non riesco a leggere i modelli di LearnHarness. Riprova.",
    retryable: true,
  },
  "session-unavailable": {
    title: "Assistente non disponibile",
    hint: "La sessione dell’assistente non è partita. Riprova.",
    retryable: true,
  },
  "no-model": {
    title: "Nessun modello AI disponibile",
    hint: "Configura un provider nelle impostazioni di LearnHarness per usare l’assistente.",
    retryable: false,
  },
  "request-rejected": {
    title: "Richiesta non avviata",
    hint: "Il messaggio non è stato inviato. Puoi riprovare.",
    retryable: true,
  },
  unknown: {
    title: "Risposta non riuscita",
    hint: "Riprova; se succede ancora, scegli un altro modello.",
    retryable: true,
  },
};

/**
 * Source of a status-code match. A bare number is not a status: it must follow `HTTP`, `status`, `code` or `error`,
 * or start a line, so `/var/log/401.log` does not match.
 */
function statusCode(codes: string): string {
  return `(?:^|\\b(?:HTTP\\/?(?:\\d(?:\\.\\d)?)?|status(?: code)?|code|error)\\s*[:=]?\\s*)(?:${codes})\\b`;
}

const PATTERNS: ReadonlyArray<readonly [FailureKind, RegExp]> = [
  ["context-too-long", new RegExp(`context[ _-]?(length|window)|too many tokens|prompt is too long|maximum context|token limit|request too large|payload too large|${statusCode("413")}`, "im")],
  ["billing", /insufficient[ _-]?quota|credit balance|billing|payment/im],
  ["rate-limit", new RegExp(`rate[ _-]?limit|too many requests|${statusCode("429")}`, "im")],
  ["auth", new RegExp(`api[ _-]?key|unauthori[sz]ed|forbidden|authentication|permission denied|${statusCode("401|403")}`, "im")],
  ["network", /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|connection error|network|(?:^|:\s*)terminated\s*$/im],
  [
    "model-unavailable",
    new RegExp(
      `overloaded|unavailable|capacity|\\bmodel\\b[^.\\n]*\\b(?:not found|does not exist|not available)\\b|\\b(?:not found|does not exist)\\b[^.\\n]*\\bmodel\\b|${statusCode("404|5\\d\\d")}`,
      "im",
    ),
  ],
];

const EMPTY_PATTERN = /empty (response|reply|message)|no (text|content)\b/i;

/** Label of the banner action for a blocking failure, or null when nothing the student can do from the panel. */
export function blockingActionLabel(failure: ClassifiedFailure): string | null {
  if (!failure.blocking) return null;
  return failure.kind === "no-model" ? "Ricontrolla" : failure.retryable ? "Riprova" : null;
}

function kindOfText(text: string): FailureKind | null {
  for (const [kind, pattern] of PATTERNS) if (pattern.test(text)) return kind;
  return null;
}

function build(kind: FailureKind, detail: string, blocking: boolean, hint?: string): ClassifiedFailure {
  const copy = COPY[kind];
  return {
    kind,
    title: copy.title,
    hint: hint ?? copy.hint,
    detail,
    retryable: copy.retryable,
    blocking,
    tone: copy.tone ?? "error",
  };
}

export function classifyFailure(input: FailureInput): ClassifiedFailure {
  const detail = (input.error ?? "").trim();
  switch (input.origin) {
    case "no-model":
      return build("no-model", detail, true);
    case "catalog":
      return build("catalog-unavailable", detail, true);
    case "session-init":
      return build("session-unavailable", detail, true);
    case "send-rejected": {
      const kind = kindOfText(detail);
      if (kind) return build(kind, detail, false);
      return build("request-rejected", detail, false, detail ? firstSentence(detail) : undefined);
    }
    case "generation": {
      if (input.status === "interrupted") {
        return input.userStopped ? build("user-stopped", "", false) : build("backend-interrupted", detail, false);
      }
      const kind = kindOfText(detail);
      if (kind) return build(kind, detail, false);
      if (EMPTY_PATTERN.test(detail) || (detail === "" && input.emptyText)) return build("empty-response", detail, false);
      return build("unknown", detail, false);
    }
  }
}

function firstSentence(text: string): string {
  const line = text.split("\n")[0]!.trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** After this many consecutive failures of one kind on one model, switching model beats retrying. */
const ESCALATE_AFTER = 2;

export interface FailureStreak {
  kind: FailureKind;
  modelKey: string;
  count: number;
}

export function nextFailureStreak(previous: FailureStreak | null, kind: FailureKind, modelKey: string): FailureStreak {
  if (previous && previous.kind === kind && previous.modelKey === modelKey) {
    return { kind, modelKey, count: previous.count + 1 };
  }
  return { kind, modelKey, count: 1 };
}

export function shouldEscalate(failure: ClassifiedFailure, streak: FailureStreak | null): boolean {
  return failure.retryable && streak !== null && streak.kind === failure.kind && streak.count >= ESCALATE_AFTER;
}

export interface StreakState {
  streak: FailureStreak | null;
  /** The run whose failure was already counted, so repeated snapshots of one failure count once. */
  countedRunId: number | null;
}

export const EMPTY_STREAK_STATE: StreakState = { streak: null, countedRunId: null };

/**
 * Counts one failure per run. A failure seen right after a reload (`restored`) is not a new attempt, and a stop
 * is not a provider failure.
 */
export function recordFailure(
  state: StreakState,
  input: { kind: FailureKind; modelKey: string; runId: number; restored: boolean },
): StreakState {
  if (state.countedRunId === input.runId) return state;
  if (input.restored) return { streak: state.streak, countedRunId: input.runId };
  if (input.kind === "user-stopped") return { streak: null, countedRunId: input.runId };
  return { streak: nextFailureStreak(state.streak, input.kind, input.modelKey), countedRunId: input.runId };
}
