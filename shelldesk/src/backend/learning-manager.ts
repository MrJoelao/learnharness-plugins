/**
 * Active-learning backend: learner context, deterministic profile updates and lab checks.
 * Workspace handlers validate `workspaceId`; every handler answers `{ ok: true, ... } | { ok: false, error }`.
 */
import type { PluginBackendContext } from "learnharness-plugin-api";
import { parseLabCheck, type LabCheck, type LabCheckOutcome } from "../core/lab-checks.ts";
import {
  applyLabCheckEvent,
  formatProfileForPrompt,
  profileItems,
  type LearnerProfile,
} from "../core/learner-profile.ts";
import { redactSensitiveText } from "../core/redact.ts";
import { isSafeId } from "../core/safe-id.ts";
import { runLabCheck, type TargetExec } from "./lab-check-runner.ts";
import { deleteAllProfiles, readProfile, updateProfile } from "./learning-store.ts";
import { executeTargetCommand } from "./target-exec.ts";

const LEARNER_CONTEXT_MAX_CHARS = 1_500;
const INVALID_WORKSPACE = "Identificativo workspace non valido.";

export interface LabCheckTargetRef {
  workspaceId: string;
  containerId?: string;
}

export interface LearningService {
  /** Explicit student action (card button): runs the check and records a real attempt in the profile. */
  runCheck(check: LabCheck, target: LabCheckTargetRef): Promise<LabCheckOutcome>;
  dispose(): void;
}

export interface LearningDeps {
  exec?: TargetExec;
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

export function registerLearningHandlers(
  ctx: Pick<PluginBackendContext, "handle" | "events" | "dataDirectory">,
  deps: LearningDeps = {},
): LearningService {
  const { dataDirectory } = ctx;
  const exec = deps.exec ?? executeTargetCommand;
  const now = () => new Date().toISOString();
  let disposed = false;

  function emit(topic: string, data: unknown): void {
    try {
      ctx.events.emit(topic, data);
    } catch {
      // Expired activation: nobody is listening.
    }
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
    }
    emit("lab-check-result", { workspaceId: target.workspaceId, checkId: check.id, verificationCommand: check.verificationCommand, outcome });
    return outcome;
  }

  function learnerContext(profile: LearnerProfile): { text: string; sourceLabel: string; items: string[] } {
    const items = profileItems(profile);
    const body = formatProfileForPrompt(profile, LEARNER_CONTEXT_MAX_CHARS - 40);
    if (!body) return { text: "", sourceLabel: "", items: [] };
    const text = redactSensitiveText(`Practical check history of this workspace:\n${body}`).slice(0, LEARNER_CONTEXT_MAX_CHARS);
    const count = profile.labChecks.length;
    return { text, sourceLabel: `Profilo: ${count} ${count === 1 ? "verifica pratica" : "verifiche pratiche"}`, items };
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

    ctx.handle("profile-reset-all", async () => {
      const deleted = await deleteAllProfiles(dataDirectory);
      if (!deleted.ok) return { ok: false, error: deleted.error };
      emit("learning-profile-reset", {});
      return { ok: true };
    }),

    ctx.handle("lab-check-run", forWorkspace(async (input, workspaceId) => {
      const check = parseLabCheck(input.check);
      if (!check) return { ok: false, error: "Verifica non valida." };
      return { ok: true, outcome: await runCheck(check, { workspaceId, containerId: optionalString(input.containerId) }) };
    })),
  ];

  return {
    runCheck,
    dispose() {
      disposed = true;
      for (const unregister of handles) unregister();
    },
  };
}
