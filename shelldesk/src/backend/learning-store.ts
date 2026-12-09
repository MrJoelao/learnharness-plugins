import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  emptyProfile,
  normalizeProfile,
  parseLearnerProfile,
  type LearnerProfile,
} from "../core/learner-profile.ts";
import { isSafeId } from "../core/safe-id.ts";
import { parseFlashcardFile, toMarkdown, type FlashcardFile } from "../core/flashcards.ts";

const PROFILE_DIR_NAME = "learner-profiles";
const FLASHCARD_DIR_NAME = "flashcards";
const CORRUPT_FLASHCARDS = "File delle flashcard illeggibile o di versione non supportata: spostalo o rimuovilo per continuare.";
const INVALID_WORKSPACE = "Identificativo workspace non valido.";
const CORRUPT_PROFILE = "Profilo di studio illeggibile o di versione non supportata: reimpostalo per continuare.";

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: string };

type Loaded = { kind: "missing" } | { kind: "invalid" } | { kind: "ok"; profile: LearnerProfile };

export function profilePath(dataDirectory: string, workspaceId: string): string {
  return join(dataDirectory, PROFILE_DIR_NAME, `${workspaceId}.json`);
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function loadFromDisk(dataDirectory: string, workspaceId: string): Promise<Loaded> {
  let text: string;
  try {
    text = await readFile(profilePath(dataDirectory, workspaceId), "utf8");
  } catch (error) {
    if (isNotFound(error)) return { kind: "missing" };
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  const profile = parseLearnerProfile(raw);
  if (!profile || profile.workspaceId !== workspaceId) return { kind: "invalid" };
  return { kind: "ok", profile };
}

async function writeToDisk(dataDirectory: string, profile: LearnerProfile): Promise<void> {
  const target = profilePath(dataDirectory, profile.workspaceId);
  await mkdir(join(dataDirectory, PROFILE_DIR_NAME), { recursive: true });
  const tmp = `${target}.tmp`;
  await writeFile(tmp, `${JSON.stringify(normalizeProfile(profile), null, 2)}\n`, "utf8");
  await rename(tmp, target);
}

// One chain per workspace: every mutation waits for the previous one, so read-modify-write cannot lose updates.
const queues = new Map<string, Promise<unknown>>();

function serialize<T>(workspaceId: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(workspaceId) ?? Promise.resolve()).then(task);
  queues.set(workspaceId, run.catch(() => undefined));
  return run;
}

/** Missing or unreadable file yields an empty profile. The corrupt file is not rewritten by reads. */
export async function readProfile(
  dataDirectory: string,
  workspaceId: string,
  now: string,
): Promise<StoreResult<LearnerProfile>> {
  if (!isSafeId(workspaceId)) return { ok: false, error: INVALID_WORKSPACE };
  try {
    const loaded = await loadFromDisk(dataDirectory, workspaceId);
    return { ok: true, value: loaded.kind === "ok" ? loaded.profile : emptyProfile(workspaceId, now) };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/**
 * Serialized read-modify-write. A corrupt file is refused rather than overwritten,
 * so an unreadable or newer-version profile is only discarded by an explicit reset.
 */
export function updateProfile(
  dataDirectory: string,
  workspaceId: string,
  now: string,
  update: (profile: LearnerProfile) => LearnerProfile,
): Promise<StoreResult<LearnerProfile>> {
  if (!isSafeId(workspaceId)) return Promise.resolve({ ok: false, error: INVALID_WORKSPACE });
  return serialize(workspaceId, async (): Promise<StoreResult<LearnerProfile>> => {
    try {
      const loaded = await loadFromDisk(dataDirectory, workspaceId);
      if (loaded.kind === "invalid") return { ok: false, error: CORRUPT_PROFILE };
      const base = loaded.kind === "ok" ? loaded.profile : emptyProfile(workspaceId, now);
      const next = normalizeProfile({ ...update(base), workspaceId });
      await writeToDisk(dataDirectory, next);
      return { ok: true, value: next };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
}

/** Reset: removes the workspace profile. Deleting a missing profile succeeds. */
export function deleteProfile(dataDirectory: string, workspaceId: string): Promise<StoreResult<void>> {
  if (!isSafeId(workspaceId)) return Promise.resolve({ ok: false, error: INVALID_WORKSPACE });
  return serialize(workspaceId, async (): Promise<StoreResult<void>> => {
    try {
      await rm(profilePath(dataDirectory, workspaceId), { force: true });
      return { ok: true, value: undefined };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
}

export function flashcardPaths(dataDirectory: string, workspaceId: string): { json: string; markdown: string } {
  const base = join(dataDirectory, FLASHCARD_DIR_NAME, workspaceId);
  return { json: `${base}.json`, markdown: `${base}.md` };
}

async function loadFlashcards(
  dataDirectory: string,
  workspaceId: string,
): Promise<{ kind: "missing" } | { kind: "invalid" } | { kind: "ok"; file: FlashcardFile }> {
  let text: string;
  try {
    text = await readFile(flashcardPaths(dataDirectory, workspaceId).json, "utf8");
  } catch (error) {
    if (isNotFound(error)) return { kind: "missing" };
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  const file = parseFlashcardFile(raw);
  if (!file || file.workspaceId !== workspaceId) return { kind: "invalid" };
  return { kind: "ok", file };
}

async function writeFlashcardFiles(dataDirectory: string, file: FlashcardFile): Promise<void> {
  const paths = flashcardPaths(dataDirectory, file.workspaceId);
  await mkdir(join(dataDirectory, FLASHCARD_DIR_NAME), { recursive: true });
  for (const [target, content] of [
    [paths.json, `${JSON.stringify(file, null, 2)}\n`],
    [paths.markdown, toMarkdown(file)],
  ] as const) {
    const tmp = `${target}.tmp`;
    await writeFile(tmp, content, "utf8");
    await rename(tmp, target);
  }
}

/** Missing file yields an empty flashcard file. A corrupt file is reported, never overwritten by reads. */
export async function readFlashcards(
  dataDirectory: string,
  workspaceId: string,
  now: string,
): Promise<StoreResult<FlashcardFile>> {
  if (!isSafeId(workspaceId)) return { ok: false, error: INVALID_WORKSPACE };
  try {
    const loaded = await loadFlashcards(dataDirectory, workspaceId);
    if (loaded.kind === "invalid") return { ok: false, error: CORRUPT_FLASHCARDS };
    const value: FlashcardFile =
      loaded.kind === "ok" ? loaded.file : { version: 1, workspaceId, updatedAt: now, cards: [] };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/** Serialized read-modify-write of the JSON export; the Markdown export is regenerated with it. */
export function updateFlashcards(
  dataDirectory: string,
  workspaceId: string,
  now: string,
  update: (file: FlashcardFile) => FlashcardFile,
): Promise<StoreResult<FlashcardFile>> {
  if (!isSafeId(workspaceId)) return Promise.resolve({ ok: false, error: INVALID_WORKSPACE });
  return serialize(workspaceId, async (): Promise<StoreResult<FlashcardFile>> => {
    try {
      const loaded = await loadFlashcards(dataDirectory, workspaceId);
      if (loaded.kind === "invalid") return { ok: false, error: CORRUPT_FLASHCARDS };
      const base: FlashcardFile =
        loaded.kind === "ok" ? loaded.file : { version: 1, workspaceId, updatedAt: now, cards: [] };
      const next = update(base);
      await writeFlashcardFiles(dataDirectory, next);
      return { ok: true, value: next };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
}
