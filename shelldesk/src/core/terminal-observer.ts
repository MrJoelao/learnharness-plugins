/** Detects a student stuck in a terminal from finished episodes. Pure: time comes from `now`, no I/O. */

import type { TerminalEpisode } from "./terminal-episodes.ts";

export type StuckSignalKind = "repeated-failure" | "error-pattern";

export interface StuckSignal {
  readonly kind: StuckSignalKind;
  readonly command: string | null;
  readonly pattern: string | null;
  readonly episodeId: string;
  readonly key: string;
}

export interface TerminalObserverOptions {
  failureThreshold?: number;
  windowMs?: number;
  cooldownMs?: number;
}

export interface TerminalObserver {
  evaluate(episodes: readonly TerminalEpisode[], now: number): StuckSignal | null;
  dismiss(key: string, now: number): void;
}

/** `reason` is display text (no markdown, no call to action); `prompt` is what the assistant receives. */
export function formatStuckHint(signal: StuckSignal): { reason: string; prompt: string } {
  if (signal.kind === "repeated-failure" && !signal.command) {
    return {
      reason: "Diversi comandi falliti di fila",
      prompt: "Sono bloccato: diversi comandi di fila stanno fallendo. Dammi un indizio.",
    };
  }
  if (signal.command) {
    return {
      reason: `Errore ricorrente su «${signal.command}»`,
      prompt: `Sono bloccato: il comando \`${signal.command}\` continua a fallire. Dammi un indizio.`,
    };
  }
  const pattern = signal.pattern ?? "errore sconosciuto";
  return {
    reason: `Errore ricorrente: ${pattern}`,
    prompt: `Sono bloccato: nel terminale continua a comparire l'errore "${pattern}". Dammi un indizio.`,
  };
}

export const ERROR_PATTERNS = [
  "Permission denied",
  "Connection refused",
  "command not found",
  "No such file or directory",
  "Cannot connect to the Docker daemon",
  "Host key verification failed",
  "syntax error",
] as const;

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_WINDOW_MS = 5 * 60_000;
const DEFAULT_COOLDOWN_MS = 10 * 60_000;
const MIN_REPEATS = 2;

const normalizeCommand = (command: string | null): string | null => command?.trim() || null;
const INTERRUPT_EXIT_CODES = new Set([130, 148]);
const EXIT_1_IS_ANSWER = new Set(["grep", "egrep", "fgrep", "rg", "test", "[", "diff", "cmp"]);

/** Non-zero exit that signals a real problem: not Ctrl+C/Ctrl+Z, nor exit 1 from "no match"/"false" commands. */
export function isMeaningfulFailure(ep: TerminalEpisode): boolean {
  if (ep.exitCode === null || ep.exitCode === 0 || INTERRUPT_EXIT_CODES.has(ep.exitCode)) return false;
  if (ep.exitCode !== 1) return true;
  const words = (normalizeCommand(ep.command) ?? "").split(/\s+/);
  const first = words[0] === "sudo" ? words[1] : words[0];
  return !EXIT_1_IS_ANSWER.has(first ?? "");
}
const mentions = (ep: TerminalEpisode, pattern: string): boolean =>
  ep.outputExcerpt.toLowerCase().includes(pattern.toLowerCase());

/** `recent` is finished, in-window episodes in chronological order. */
function detectRepeatedFailure(recent: readonly TerminalEpisode[], threshold: number): StuckSignal | null {
  const counts = new Map<string, number>();
  let repeated: TerminalEpisode | undefined;
  for (const ep of recent) {
    if (ep.exitCode === 0) counts.clear();
    else if (isMeaningfulFailure(ep)) {
      const failed = normalizeCommand(ep.command);
      if (failed === null) continue;
      const n = (counts.get(failed) ?? 0) + 1;
      counts.set(failed, n);
      if (n >= MIN_REPEATS) repeated = ep;
    }
  }
  if (repeated) {
    const command = normalizeCommand(repeated.command);
    return { kind: "repeated-failure", command, pattern: null, episodeId: repeated.id, key: `repeated-failure:${command}` };
  }

  const streak = recent.slice(-threshold);
  const last = streak.at(-1);
  if (last && streak.length === threshold && streak.every(isMeaningfulFailure)) {
    return { kind: "repeated-failure", command: null, pattern: null, episodeId: last.id, key: "repeated-failure:streak" };
  }
  return null;
}

function detectErrorPattern(recent: readonly TerminalEpisode[]): StuckSignal | null {
  const latest = recent.at(-1);
  if (!latest) return null;
  const pattern = ERROR_PATTERNS.find((p) => mentions(latest, p));
  if (pattern === undefined) return null;
  if (recent.filter((ep) => mentions(ep, pattern)).length < MIN_REPEATS) return null;
  return {
    kind: "error-pattern",
    command: normalizeCommand(latest.command),
    pattern,
    episodeId: latest.id,
    key: `error-pattern:${pattern}`,
  };
}

export function createTerminalObserver(opts: TerminalObserverOptions = {}): TerminalObserver {
  const failureThreshold = opts.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  const windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
  const cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const suppressedUntil = new Map<string, number>();

  const suppress = (key: string, now: number): void => {
    suppressedUntil.set(key, now + cooldownMs);
  };
  const isSuppressed = (key: string, now: number): boolean => {
    const until = suppressedUntil.get(key);
    return until !== undefined && now < until;
  };

  return {
    evaluate(episodes, now) {
      const recent = episodes.filter((ep) => ep.endedAt !== null && ep.endedAt >= now - windowMs);
      if (recent.at(-1)?.exitCode === 0) return null;

      for (const signal of [detectRepeatedFailure(recent, failureThreshold), detectErrorPattern(recent)]) {
        if (signal && !isSuppressed(signal.key, now)) {
          suppress(signal.key, now);
          return signal;
        }
      }
      return null;
    },
    dismiss(key, now) {
      suppress(key, now);
    },
  };
}
