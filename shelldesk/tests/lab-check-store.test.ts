import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deleteSessionChecks, pruneStaleChecks, readSessionChecks, writeSessionChecks, type StoredLabCheck } from "../src/backend/lab-check-store.ts";

const entry = (id: string): StoredLabCheck => ({
  check: { id, title: id, objective: "o", hint: "h", verificationCommand: "true", expectedExitCode: 0, assertions: [] },
  toolCallId: null,
});
const exists = (p: string) => access(p).then(() => true, () => false);

test("concurrent writes land in order and the last one wins", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcs-"));
  const results = await Promise.all([1, 2, 3, 4, 5].map((n) => writeSessionChecks(dir, "s1", Array.from({ length: n }, (_, i) => entry(`c${i}`)))));
  assert.ok(results.every(Boolean));
  assert.equal((await readSessionChecks(dir, "s1")).length, 5);
});

test("delete after an in-flight write leaves no file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcs-"));
  const write = writeSessionChecks(dir, "s1", [entry("a")]);
  await deleteSessionChecks(dir, "s1");
  await write;
  assert.equal(await exists(join(dir, "lab-checks", "s1.json")), false);
});

test("prune removes only files older than 30 days", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcs-"));
  await mkdir(join(dir, "lab-checks"));
  const old = join(dir, "lab-checks", "old.json");
  const fresh = join(dir, "lab-checks", "fresh.json");
  await writeFile(old, "[]");
  await writeFile(fresh, "[]");
  const past = new Date(Date.now() - 31 * 24 * 3600 * 1000);
  await utimes(old, past, past);
  assert.equal(await pruneStaleChecks(dir), 1);
  assert.equal(await exists(old), false);
  assert.equal(await exists(fresh), true);
});
