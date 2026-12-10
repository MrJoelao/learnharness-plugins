import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseLabCheck, type LabCheck } from "../core/lab-checks.ts";
import { isSafeId } from "../core/safe-id.ts";

export const MAX_STORED_CHECKS = 50;
const DIR_NAME = "lab-checks";

export interface StoredLabCheck {
  check: LabCheck;
  /** The `propose_lab_check` call that produced the card, used to place it after its message. */
  toolCallId: string | null;
}

function pathFor(dataDirectory: string, sessionId: string): string | null {
  return isSafeId(sessionId) ? join(dataDirectory, DIR_NAME, `${sessionId}.json`) : null;
}

function parseEntries(raw: unknown): StoredLabCheck[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, StoredLabCheck>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const check = parseLabCheck(Reflect.get(item, "check"));
    if (!check) continue;
    const toolCallId = Reflect.get(item, "toolCallId");
    byId.delete(check.id);
    byId.set(check.id, { check, toolCallId: typeof toolCallId === "string" ? toolCallId : null });
  }
  return [...byId.values()].slice(-MAX_STORED_CHECKS);
}

export async function readSessionChecks(dataDirectory: string, sessionId: string): Promise<StoredLabCheck[]> {
  const target = pathFor(dataDirectory, sessionId);
  if (!target) return [];
  try {
    return parseEntries(JSON.parse(await readFile(target, "utf8")));
  } catch {
    return [];
  }
}

/** Writes and deletes for one session run strictly in order, so a delete can never be undone by an earlier write. */
const queues = new Map<string, Promise<unknown>>();
function enqueue<T>(target: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(target) ?? Promise.resolve()).then(task, task);
  const tail = run.catch(() => undefined);
  queues.set(target, tail);
  void tail.then(() => {
    if (queues.get(target) === tail) queues.delete(target);
  });
  return run;
}

export function writeSessionChecks(dataDirectory: string, sessionId: string, entries: readonly StoredLabCheck[]): Promise<boolean> {
  const target = pathFor(dataDirectory, sessionId);
  if (!target) return Promise.resolve(false);
  const body = `${JSON.stringify(entries.slice(-MAX_STORED_CHECKS), null, 2)}\n`;
  return enqueue(target, async () => {
    try {
      await mkdir(join(dataDirectory, DIR_NAME), { recursive: true });
      const tmp = `${target}.tmp`;
      await writeFile(tmp, body, "utf8");
      await rename(tmp, target);
      return true;
    } catch {
      return false;
    }
  });
}

export async function deleteSessionChecks(dataDirectory: string, sessionId: string): Promise<void> {
  const target = pathFor(dataDirectory, sessionId);
  if (target) await enqueue(target, () => rm(target, { force: true })).catch(() => undefined);
}

const PRUNE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_MAX_FILES = 500;

/** Best-effort: drops stored checks of sessions untouched for 30 days. */
export async function pruneStaleChecks(dataDirectory: string, now = Date.now()): Promise<number> {
  let removed = 0;
  try {
    const dir = join(dataDirectory, DIR_NAME);
    for (const name of (await readdir(dir)).slice(0, PRUNE_MAX_FILES)) {
      if (!name.endsWith(".json")) continue;
      try {
        const file = join(dir, name);
        if (now - (await stat(file)).mtimeMs > PRUNE_MAX_AGE_MS) {
          await rm(file, { force: true });
          removed += 1;
        }
      } catch {
        // Ignore unreadable entries.
      }
    }
  } catch {
    // No directory yet.
  }
  return removed;
}
