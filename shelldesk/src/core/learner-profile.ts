/** Per-workspace learner profile: certain facts only (lab-check results). Parsing, bounds and reducers. Pure. */
import { redactSensitiveText } from "./redact.ts";
import { isSafeId } from "./safe-id.ts";

export const MAX_LAB_CHECKS = 50;
const MAX_PROMPT_ITEMS = 5;
const MAX_TEXT = 160;

export interface LabCheckRecord {
  checkId: string;
  title: string;
  passed: boolean;
  attempts: number;
  lastAt: string;
}

export interface LearnerProfile {
  version: 2;
  workspaceId: string;
  updatedAt: string;
  labChecks: LabCheckRecord[];
}

export interface LabCheckEvent {
  checkId: string;
  title: string;
  passed: boolean;
  at: string;
}

/** Redacts credentials and caps length. Every stored free-text field goes through this. */
function sanitizeText(value: string): string {
  return redactSensitiveText(value).trim().slice(0, MAX_TEXT);
}

function newestFirst<T>(items: readonly T[], at: (item: T) => string, max: number): T[] {
  return [...items].sort((a, b) => Date.parse(at(b)) - Date.parse(at(a))).slice(0, max);
}

/** Re-applies redaction and bounds to any profile, whatever its origin. */
export function normalizeProfile(p: LearnerProfile): LearnerProfile {
  const labChecks = p.labChecks.map((r) => ({ ...r, title: sanitizeText(r.title) }));
  return {
    version: 2,
    workspaceId: p.workspaceId,
    updatedAt: p.updatedAt,
    labChecks: newestFirst(labChecks, (r) => r.lastAt, MAX_LAB_CHECKS),
  };
}

export function emptyProfile(workspaceId: string, now: string): LearnerProfile {
  return { version: 2, workspaceId, updatedAt: now, labChecks: [] };
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseAll<T>(items: unknown, parse: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(items)) return null;
  const out: T[] = [];
  for (const item of items) {
    const parsed = parse(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseLabCheck(raw: unknown): LabCheckRecord | null {
  if (!isObject(raw)) return null;
  const { checkId, title, passed, attempts, lastAt } = raw;
  if (typeof checkId !== "string" || typeof title !== "string" || typeof passed !== "boolean") return null;
  if (!isCount(attempts) || !isTimestamp(lastAt)) return null;
  return { checkId, title, passed, attempts, lastAt };
}

/** Boundary parser for untrusted stored JSON. Version 1 is migrated (its lab checks are kept); unknown versions or malformed fields give null. */
export function parseLearnerProfile(raw: unknown): LearnerProfile | null {
  if (!isObject(raw) || (raw.version !== 1 && raw.version !== 2)) return null;
  const { workspaceId, updatedAt, labChecks } = raw;
  if (typeof workspaceId !== "string" || !isSafeId(workspaceId) || !isTimestamp(updatedAt)) return null;
  const parsedLabChecks = parseAll(labChecks, parseLabCheck);
  if (!parsedLabChecks) return null;
  return normalizeProfile({ version: 2, workspaceId, updatedAt, labChecks: parsedLabChecks });
}

/** Records a lab-check result; every event is a real attempt, even two within the same millisecond. */
export function applyLabCheckEvent(p: LearnerProfile, e: LabCheckEvent): LearnerProfile {
  const existing = p.labChecks.find((r) => r.checkId === e.checkId);
  const record: LabCheckRecord = {
    checkId: e.checkId,
    title: sanitizeText(e.title),
    passed: e.passed,
    attempts: (existing?.attempts ?? 0) + 1,
    lastAt: e.at,
  };
  const others = p.labChecks.filter((r) => r.checkId !== e.checkId);
  return normalizeProfile({ ...p, updatedAt: e.at, labChecks: [record, ...others] });
}

/** Human-readable (Italian) lines of the profile: what the assistant is told about the student, newest first. */
export function profileItems(profile: LearnerProfile): string[] {
  return profile.labChecks.slice(0, MAX_PROMPT_ITEMS).map((r) => {
    const attempts = r.attempts === 1 ? "1 tentativo" : `${r.attempts} tentativi`;
    return `${r.title}: ${r.passed ? "superata" : "non superata"} (${attempts})`;
  });
}

/** Model-facing summary: redacted, tag-neutralized, line-fitted within maxChars. Empty when nothing is recorded. */
export function formatProfileForPrompt(profile: LearnerProfile, maxChars = 700): string {
  const clean = (value: string) => redactSensitiveText(value).replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = profile.labChecks
    .slice(0, MAX_PROMPT_ITEMS)
    .map((r) => `- ${clean(r.title)}: ${r.passed ? "passed" : "not passed"} (${r.attempts} ${r.attempts === 1 ? "attempt" : "attempts"})`);
  if (lines.length === 0) return "";
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    length += (kept.length > 0 ? 1 : 0) + line.length;
    if (length > maxChars) break;
    kept.push(line);
  }
  return kept.join("\n");
}
