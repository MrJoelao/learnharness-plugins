import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  MAX_LAB_CHECKS,
  applyLabCheckEvent,
  emptyProfile,
  formatProfileForPrompt,
  parseLearnerProfile,
  profileItems,
} from "../src/core/learner-profile.ts";
import {
  deleteProfile,
  profilePath,
  readProfile,
  updateProfile,
} from "../src/backend/learning-store.ts";

const NOW = "2026-01-01T10:00:00.000Z";

async function withDataDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-learner-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("emptyProfile is version 2 with an empty lab-check list", () => {
  assert.deepEqual(emptyProfile("ws_abc", NOW), { version: 2, workspaceId: "ws_abc", updatedAt: NOW, labChecks: [] });
});

test("parseLearnerProfile rejects unknown versions and malformed shapes", () => {
  assert.equal(parseLearnerProfile({ ...emptyProfile("ws_abc", NOW), version: 3 }), null);
  assert.equal(parseLearnerProfile(null), null);
  assert.equal(parseLearnerProfile("not json object"), null);
  assert.equal(parseLearnerProfile({ version: 2, workspaceId: "ws_abc" }), null);
  const badCheck = { ...emptyProfile("ws_abc", NOW), labChecks: [{ checkId: "c", title: "t", passed: "yes", attempts: 1, lastAt: NOW }] };
  assert.equal(parseLearnerProfile(badCheck), null);
});

test("parseLearnerProfile migrates version 1 by keeping lab checks only", () => {
  const check = { checkId: "c1", title: "Permessi", passed: true, attempts: 2, lastAt: NOW };
  const v1 = {
    version: 1,
    workspaceId: "ws_abc",
    updatedAt: NOW,
    concepts: [{ id: "x", label: "X", level: "mastered", passes: 3, lastAt: NOW }],
    misconceptions: [],
    labChecks: [check],
  };
  assert.deepEqual(parseLearnerProfile(v1), { version: 2, workspaceId: "ws_abc", updatedAt: NOW, labChecks: [check] });
  assert.equal(parseLearnerProfile({ ...v1, labChecks: "nope" }), null);
});

test("profileItems and formatProfileForPrompt list the lab checks the assistant receives", () => {
  let p = emptyProfile("ws_abc", NOW);
  p = applyLabCheckEvent(p, { checkId: "c1", title: "Permessi di uno script", passed: false, at: "2026-01-01T10:01:00.000Z" });
  p = applyLabCheckEvent(p, { checkId: "c1", title: "Permessi di uno script", passed: true, at: "2026-01-01T10:02:00.000Z" });
  p = applyLabCheckEvent(p, { checkId: "c2", title: "Host <b>", passed: false, at: "2026-01-01T10:03:00.000Z" });
  assert.deepEqual(profileItems(p), ["Host <b>: non superata (1 tentativo)", "Permessi di uno script: superata (2 tentativi)"]);
  const prompt = formatProfileForPrompt(p);
  assert.match(prompt, /- Permessi di uno script: passed \(2 attempts\)/);
  assert.match(prompt, /- Host &lt;b&gt;: not passed \(1 attempt\)/);
  assert.equal(formatProfileForPrompt(emptyProfile("ws_abc", NOW)), "");
  assert.deepEqual(profileItems(emptyProfile("ws_abc", NOW)), []);
});

test("parseLearnerProfile redacts secrets stored in free text", () => {
  const parsed = parseLearnerProfile({
    ...emptyProfile("ws_abc", NOW),
    labChecks: [
      {
        checkId: "c1",
        title: "login password=hunter2 check",
        passed: true,
        attempts: 1,
        lastAt: NOW,
      },
    ],
  });
  assert.ok(parsed);
  const title = parsed.labChecks[0]?.title ?? "";
  assert.ok(!title.includes("hunter2"), title);
});

test("applyLabCheckEvent records history, counts attempts and redacts titles", () => {
  let p = emptyProfile("ws_abc", NOW);
  p = applyLabCheckEvent(p, {
    
    checkId: "c1",
    title: "API sk-abcdefghijklmnopqrstuvwx1234 setup",
    passed: false,
    at: "2026-01-01T10:01:00.000Z",
  });
  p = applyLabCheckEvent(p, {
    
    checkId: "c1",
    title: "API sk-abcdefghijklmnopqrstuvwx1234 setup",
    passed: true,
    at: "2026-01-01T10:02:00.000Z",
  });
  assert.equal(p.labChecks.length, 1);
  const record = p.labChecks[0];
  assert.equal(record?.checkId, "c1");
  assert.equal(record?.passed, true);
  assert.equal(record?.attempts, 2);
  assert.equal(record?.lastAt, "2026-01-01T10:02:00.000Z");
  assert.ok(!(record?.title ?? "").includes("abcdefghijklmnopqrstuvwx1234"));
});

test("applyLabCheckEvent counts two attempts that share a timestamp", () => {
  const event = {
    checkId: "c1",
    title: "Check",
    passed: true,
    at: "2026-01-01T10:01:00.000Z",
  };
  const twice = applyLabCheckEvent(applyLabCheckEvent(emptyProfile("ws_abc", NOW), event), event);
  assert.equal(twice.labChecks[0]?.attempts, 2);
});

test("lab-check history keeps only the newest entries", () => {
  let p = emptyProfile("ws_abc", NOW);
  for (let i = 0; i < MAX_LAB_CHECKS + 5; i++) {
    p = applyLabCheckEvent(p, {
      
      checkId: `c${i}`,
      title: `Check ${i}`,
      passed: true,
      at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    });
  }
  assert.equal(p.labChecks.length, MAX_LAB_CHECKS);
  assert.equal(p.labChecks[0]?.checkId, `c${MAX_LAB_CHECKS + 4}`);
});

test("persistence round-trip in a per-workspace file", async () => {
  await withDataDir(async (dir) => {
    const saved = await updateProfile(dir, "ws_abc", NOW, (p) =>
      applyLabCheckEvent(p, { checkId: "c1", title: "Check", passed: true, at: NOW }),
    );
    assert.equal(saved.ok, true);
    const loaded = await readProfile(dir, "ws_abc", NOW);
    assert.equal(loaded.ok, true);
    if (loaded.ok) assert.equal(loaded.value.labChecks[0]?.checkId, "c1");
    const raw = JSON.parse(await readFile(profilePath(dir, "ws_abc"), "utf8")) as unknown;
    assert.equal(parseLearnerProfile(raw)?.version, 2);
  });
});

test("secrets are redacted before they reach disk", async () => {
  await withDataDir(async (dir) => {
    await updateProfile(dir, "ws_abc", NOW, (p) =>
      applyLabCheckEvent(p, { checkId: "c1", title: "password=hunter2 check", passed: true, at: NOW }),
    );
    const onDisk = await readFile(profilePath(dir, "ws_abc"), "utf8");
    assert.ok(!onDisk.includes("hunter2"));
  });
});

test("a stored version 1 file is read as version 2 and rewritten on update", async () => {
  await withDataDir(async (dir) => {
    await mkdir(join(dir, "learner-profiles"), { recursive: true });
    const check = { checkId: "c1", title: "Permessi", passed: true, attempts: 1, lastAt: NOW };
    await writeFile(profilePath(dir, "ws_abc"), JSON.stringify({ version: 1, workspaceId: "ws_abc", updatedAt: NOW, concepts: [], misconceptions: [], labChecks: [check] }), "utf8");
    const loaded = await readProfile(dir, "ws_abc", NOW);
    assert.equal(loaded.ok && loaded.value.version, 2);
    await updateProfile(dir, "ws_abc", NOW, (p) => p);
    const raw = JSON.parse(await readFile(profilePath(dir, "ws_abc"), "utf8")) as Record<string, unknown>;
    assert.equal(raw.version, 2);
    assert.equal("concepts" in raw, false);
  });
});

test("missing file reads as empty profile", async () => {
  await withDataDir(async (dir) => {
    const loaded = await readProfile(dir, "ws_abc", NOW);
    assert.deepEqual(loaded, { ok: true, value: emptyProfile("ws_abc", NOW) });
  });
});

test("corrupt file reads as empty profile and is left untouched", async () => {
  await withDataDir(async (dir) => {
    await mkdir(join(dir, "learner-profiles"), { recursive: true });
    await writeFile(profilePath(dir, "ws_abc"), "{not json", "utf8");
    const loaded = await readProfile(dir, "ws_abc", NOW);
    assert.deepEqual(loaded, { ok: true, value: emptyProfile("ws_abc", NOW) });
    assert.equal(await readFile(profilePath(dir, "ws_abc"), "utf8"), "{not json");
  });
});

test("concurrent updates to one workspace do not lose writes", async () => {
  await withDataDir(async (dir) => {
    const ids = Array.from({ length: 10 }, (_, i) => `c${i}`);
    await Promise.all(
      ids.map((checkId) =>
        updateProfile(dir, "ws_abc", NOW, (p) =>
          applyLabCheckEvent(p, { checkId, title: checkId, passed: true, at: NOW }),
        ),
      ),
    );
    const loaded = await readProfile(dir, "ws_abc", NOW);
    assert.equal(loaded.ok && loaded.value.labChecks.length, ids.length);
  });
});

test("two concurrent updates to one workspace both apply", async () => {
  await withDataDir(async (dir) => {
    const [first, second] = await Promise.all([
      updateProfile(dir, "ws_abc", NOW, (p) => applyLabCheckEvent(p, { checkId: "a", title: "a", passed: true, at: NOW })),
      updateProfile(dir, "ws_abc", NOW, (p) => applyLabCheckEvent(p, { checkId: "b", title: "b", passed: true, at: NOW })),
    ]);
    assert.equal(first.ok && second.ok, true);
    const loaded = await readProfile(dir, "ws_abc", NOW);
    assert.equal(loaded.ok && loaded.value.labChecks.map((c) => c.checkId).sort().join(","), "a,b");
  });
});

test("deleteProfile resets the workspace profile and is idempotent", async () => {
  await withDataDir(async (dir) => {
    await updateProfile(dir, "ws_abc", NOW, (p) => p);
    assert.equal((await deleteProfile(dir, "ws_abc")).ok, true);
    assert.equal((await deleteProfile(dir, "ws_abc")).ok, true);
    assert.deepEqual(await readProfile(dir, "ws_abc", NOW), { ok: true, value: emptyProfile("ws_abc", NOW) });
  });
});

test("unsafe workspace ids are rejected before touching the filesystem", async () => {
  await withDataDir(async (dir) => {
    for (const bad of ["../escape", "a/b", "", "ws abc"]) {
      const read = await readProfile(dir, bad, NOW);
      assert.equal(read.ok, false, bad);
      const write = await updateProfile(dir, bad, NOW, (p) => p);
      assert.equal(write.ok, false, bad);
      assert.equal((await deleteProfile(dir, bad)).ok, false, bad);
    }
  });
});
