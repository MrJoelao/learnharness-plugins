/**
 * Active-learning backend: learner context, profile updates, lab checks and flashcards.
 * Every handler validates `workspaceId` and answers `{ ok: true, ... } | { ok: false, error }`.
 */
import type { PluginBackendContext } from "learnharness-plugin-api";
import { randomUUID } from "node:crypto";
import {
  buildFlashcardPrompt,
  FLASHCARD_WORKER,
  mergeApproved,
  parseFlashcardFile,
  parseFlashcardResult,
  toMarkdown,
  type FlashcardOrigin,
  type FlashcardTrigger,
} from "../core/flashcards.ts";
import { parseLabCheck, type LabCheck, type LabCheckOutcome } from "../core/lab-checks.ts";
import {
  applyLabCheckEvent,
  applyProfileDelta,
  buildProfilePrompt,
  emptyProfile,
  formatProfileForPrompt,
  localProfileDelta,
  parseProfileDelta,
  PROFILE_WORKER,
  type LearnerProfile,
  type ProfileEvent,
} from "../core/learner-profile.ts";
import { formatLearningForPrompt, LEARNING_SOURCE_LABEL, readLearning } from "../core/learning-context.ts";
import { redactSensitiveText } from "../core/redact.ts";
import { isSafeId } from "../core/safe-id.ts";
import type { AssistantWorkers } from "./assistant-workers.ts";
import { runLabCheck, type TargetExec } from "./lab-check-runner.ts";
import { deleteProfile, readProfile, updateFlashcards, updateProfile } from "./learning-store.ts";
import { executeTargetCommand } from "./target-exec.ts";

const LEARNER_CONTEXT_MAX_CHARS = 1_500;
const GRAPH_SHARE_CHARS = 900;
const PROFILE_DEBOUNCE_MS = 5_000;
const MAX_QUEUED_EVENTS = 20;
const INVALID_WORKSPACE = "Identificativo workspace non valido.";

export interface LabCheckTargetRef {
  workspaceId: string;
  containerId?: string;
}

export interface LearningService {
  /** Explicit student action (card button or approved `verify_lab_check`): runs, records, schedules the profile update. */
  runCheck(check: LabCheck, target: LabCheckTargetRef): Promise<LabCheckOutcome>;
  /** Resolves once the queued profile update of the workspace is written. */
  flushProfile(workspaceId: string): Promise<void>;
  dispose(): void;
}

export interface LearningDeps {
  workers: Pick<AssistantWorkers, "runSpec">;
  exec?: TargetExec;
  debounceMs?: number;
}

type Fields = Record<string, unknown>;
type Result = { ok: true } & Fields | { ok: false; error: string };

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldsOf(raw: unknown): Fields {
  return isFields(raw) ? raw : {};
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseTrigger(raw: unknown): { trigger: FlashcardTrigger; origin: FlashcardOrigin } | null {
  if (!isFields(raw)) return null;
  if (raw.kind === "lab-check-passed") {
    const check = parseLabCheck(raw.check);
    return check ? { trigger: { kind: "lab-check-passed", check }, origin: { kind: "lab-check", ref: check.id } } : null;
  }
  if (raw.kind === "resolved-error" && typeof raw.command === "string" && typeof raw.excerpt === "string" && raw.command.trim()) {
    const command = redactSensitiveText(raw.command).slice(0, 300);
    return {
      trigger: { kind: "resolved-error", command, excerpt: redactSensitiveText(raw.excerpt).slice(0, 2_000) },
      origin: { kind: "resolved-error", ref: command },
    };
  }
  if (raw.kind === "request" && typeof raw.topic === "string" && raw.topic.trim()) {
    return { trigger: { kind: "request", topic: redactSensitiveText(raw.topic).slice(0, 200) }, origin: { kind: "manual" } };
  }
  return null;
}

export function registerLearningHandlers(
  ctx: Pick<PluginBackendContext, "handle" | "events" | "dataDirectory" | "learning">,
  deps: LearningDeps,
): LearningService {
  const { dataDirectory } = ctx;
  const exec = deps.exec ?? executeTargetCommand;
  const debounceMs = deps.debounceMs ?? PROFILE_DEBOUNCE_MS;
  const now = () => new Date().toISOString();
  let disposed = false;

  function emit(topic: string, data: unknown): void {
    try {
      ctx.events.emit(topic, data);
    } catch {
      // Expired activation: nobody is listening.
    }
  }

  // Profile updates: debounced per workspace, one worker run at a time per workspace.
  const queued = new Map<string, ProfileEvent[]>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const flights = new Map<string, Promise<void>>();

  async function applyQueued(workspaceId: string): Promise<void> {
    const events = queued.get(workspaceId) ?? [];
    queued.delete(workspaceId);
    if (events.length === 0 || disposed) return;
    const current = await readProfile(dataDirectory, workspaceId, now());
    const base = current.ok ? current.value : emptyProfile(workspaceId, now());
    const raw = await deps.workers.runSpec(PROFILE_WORKER, buildProfilePrompt(events, base));
    const delta = parseProfileDelta(raw) ?? localProfileDelta(events);
    const at = now();
    const written = await updateProfile(dataDirectory, workspaceId, at, (profile) => applyProfileDelta(profile, delta, at));
    if (!written.ok) console.debug("[shelldesk] profile update failed", written.error);
  }

  function drain(workspaceId: string): Promise<void> {
    clearTimeout(timers.get(workspaceId));
    timers.delete(workspaceId);
    const next = (flights.get(workspaceId) ?? Promise.resolve())
      .then(() => applyQueued(workspaceId))
      .catch((error: unknown) => console.debug("[shelldesk] profile update failed", error));
    flights.set(workspaceId, next);
    void next.finally(() => {
      if (flights.get(workspaceId) === next) flights.delete(workspaceId);
    });
    return next;
  }

  function scheduleProfileUpdate(workspaceId: string, event: ProfileEvent): void {
    if (disposed) return;
    queued.set(workspaceId, [...(queued.get(workspaceId) ?? []), event].slice(-MAX_QUEUED_EVENTS));
    clearTimeout(timers.get(workspaceId));
    timers.set(workspaceId, setTimeout(() => void drain(workspaceId), debounceMs));
  }

  /** Only a real attempt says something about the student; an unavailable tool or a refused command does not. */
  function labCheckVerdict(outcome: LabCheckOutcome): boolean | null {
    switch (outcome.kind) {
      case "passed":
        return true;
      case "failed":
        return false;
      case "error":
      case "unavailable":
      case "rejected":
        return null;
      default: {
        const unreachable: never = outcome;
        return unreachable;
      }
    }
  }

  async function runCheck(check: LabCheck, target: LabCheckTargetRef): Promise<LabCheckOutcome> {
    const outcome = await runLabCheck(check, { dataDirectory, ...target }, exec);
    const passed = labCheckVerdict(outcome);
    if (passed !== null) {
      const at = now();
      const recorded = await updateProfile(dataDirectory, target.workspaceId, at, (profile) =>
        applyLabCheckEvent(profile, { checkId: check.id, title: check.title, passed, at }));
      if (!recorded.ok) console.debug("[shelldesk] lab check not recorded", recorded.error);
      scheduleProfileUpdate(target.workspaceId, { kind: "lab-check", title: check.title, objective: check.objective, passed });
    }
    emit("lab-check-result", { workspaceId: target.workspaceId, checkId: check.id, outcome });
    return outcome;
  }

  function learnerContext(profile: LearnerProfile): { text: string; sourceLabel: string } {
    const read = readLearning(() => ({ graph: ctx.learning.graph(), sessions: ctx.learning.listSessions() }));
    const parts: string[] = [];
    const labels: string[] = [];
    if (read.kind === "available") {
      const graphText = formatLearningForPrompt(read.summary, GRAPH_SHARE_CHARS);
      if (graphText) {
        parts.push(graphText);
        labels.push(LEARNING_SOURCE_LABEL(read.summary));
      }
    }
    const profileText = formatProfileForPrompt(profile, LEARNER_CONTEXT_MAX_CHARS - parts.join("\n").length - 20);
    if (profileText) {
      parts.push(`Learner profile:\n${profileText}`);
      labels.push(`Profilo: ${profile.concepts.length} concetti, ${profile.labChecks.length} verifiche`);
    }
    return { text: redactSensitiveText(parts.join("\n")).slice(0, LEARNER_CONTEXT_MAX_CHARS), sourceLabel: labels.join(" · ") };
  }

  type Handler = (input: Fields, workspaceId: string) => Promise<Result> | Result;
  /** Handler that requires a safe `workspaceId`. */
  function forWorkspace(fn: Handler) {
    return (raw: unknown) => {
      const input = fieldsOf(raw);
      return isSafeId(input.workspaceId) ? fn(input, input.workspaceId) : { ok: false, error: INVALID_WORKSPACE };
    };
  }

  const handles = [
    ctx.handle("learning-get-summary", forWorkspace(async (_input, workspaceId) => {
      const profile = await readProfile(dataDirectory, workspaceId, now());
      if (!profile.ok) return { ok: false, error: profile.error };
      return { ok: true, ...learnerContext(profile.value) };
    })),

    ctx.handle("profile-get", forWorkspace(async (_input, workspaceId) => {
      const profile = await readProfile(dataDirectory, workspaceId, now());
      return profile.ok ? { ok: true, profile: profile.value } : { ok: false, error: profile.error };
    })),

    ctx.handle("profile-reset", forWorkspace(async (_input, workspaceId) => {
      queued.delete(workspaceId);
      const deleted = await deleteProfile(dataDirectory, workspaceId);
      return deleted.ok ? { ok: true } : { ok: false, error: deleted.error };
    })),

    ctx.handle("learning-record-resolved", forWorkspace((input, workspaceId) => {
      const command = optionalString(input.command);
      if (!command) return { ok: false, error: "Comando mancante." };
      const excerpt = typeof input.excerpt === "string" ? input.excerpt : "";
      scheduleProfileUpdate(workspaceId, {
        kind: "resolved-episode",
        command: redactSensitiveText(command).slice(0, 300),
        excerpt: redactSensitiveText(excerpt).slice(0, 2_000),
      });
      return { ok: true };
    })),

    ctx.handle("lab-check-run", forWorkspace(async (input, workspaceId) => {
      const check = parseLabCheck(input.check);
      if (!check) return { ok: false, error: "Verifica non valida." };
      return { ok: true, outcome: await runCheck(check, { workspaceId, containerId: optionalString(input.containerId) }) };
    })),

    ctx.handle("flashcards-propose", forWorkspace(async (input) => {
      const parsed = parseTrigger(input.trigger);
      if (!parsed) return { ok: false, error: "Richiesta di flashcard non valida." };
      const raw = await deps.workers.runSpec(FLASHCARD_WORKER, buildFlashcardPrompt(parsed.trigger));
      const drafts = parseFlashcardResult(raw, parsed.origin, now(), randomUUID);
      return drafts
        ? { ok: true, drafts }
        : { ok: false, error: "Nessuna flashcard generata: modello economico non disponibile o risposta non valida." };
    })),

    ctx.handle("flashcards-save", forWorkspace(async (input, workspaceId) => {
      const at = now();
      const approved = parseFlashcardFile({ version: 1, workspaceId, updatedAt: at, cards: input.cards });
      if (!approved || approved.cards.length === 0) return { ok: false, error: "Flashcard non valide." };
      const saved = await updateFlashcards(dataDirectory, workspaceId, at, (file) => mergeApproved(file, approved.cards, at));
      return saved.ok
        ? { ok: true, count: saved.value.cards.length, markdown: toMarkdown(saved.value) }
        : { ok: false, error: saved.error };
    })),
  ];

  return {
    runCheck,
    flushProfile: drain,
    dispose() {
      disposed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      queued.clear();
      for (const unregister of handles) unregister();
    },
  };
}
