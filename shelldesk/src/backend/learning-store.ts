import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  emptyProfile,
  normalizeProfile,
  parseLearnerProfile,
  type LearnerProfile,
} from "../core/learner-profile.ts";
import { isSafeId } from "../core/safe-id.ts";

const PROFILE_DIR_NAME = "learner-profiles";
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
  const run = (queues.get(workspaceId) ?? Promise.resolve()).then(task, task);
  const tail = run.catch(() => undefined);
  queues.set(workspaceId, tail);
  void tail.then(() => {
    if (queues.get(workspaceId) === tail) queues.delete(workspaceId);
  });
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

/** Reset of every workspace profile. Idempotent: a missing directory or file succeeds. */
export async function deleteAllProfiles(dataDirectory: string): Promise<StoreResult<void>> {
  let names: string[];
  try {
    names = await readdir(join(dataDirectory, PROFILE_DIR_NAME));
  } catch (error) {
    return isNotFound(error) ? { ok: true, value: undefined } : { ok: false, error: errorMessage(error) };
  }
  const workspaceIds = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).filter(isSafeId);
  for (const workspaceId of workspaceIds) {
    const deleted = await deleteProfile(dataDirectory, workspaceId);
    if (!deleted.ok) return deleted;
  }
  return { ok: true, value: undefined };
}
