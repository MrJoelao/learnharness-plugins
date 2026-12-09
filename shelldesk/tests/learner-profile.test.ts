import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  MAX_CONCEPTS,
  MAX_LAB_CHECKS,
  MAX_MISCONCEPTIONS,
  applyLabCheckEvent,
  applyProfileDelta,
  emptyProfile,
  parseLearnerProfile,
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

test("emptyProfile is version 1 with empty bounded lists", () => {
  const p = emptyProfile("ws_abc", NOW);
  assert.deepEqual(p, {
    version: 1,
    workspaceId: "ws_abc",
    updatedAt: NOW,
    concepts: [],
    misconceptions: [],
    labChecks: [],
  });
});

test("parseLearnerProfile rejects unknown versions and malformed shapes", () => {
  assert.equal(parseLearnerProfile({ ...emptyProfile("ws_abc", NOW), version: 2 }), null);
  assert.equal(parseLearnerProfile(null), null);
  assert.equal(parseLearnerProfile("not json object"), null);
  assert.equal(parseLearnerProfile({ version: 1, workspaceId: "ws_abc" }), null);
  const badConcept = {
    ...emptyProfile("ws_abc", NOW),
    concepts: [{ id: "x", label: "X", level: "expert", passes: 1, lastAt: NOW }],
  };
  assert.equal(parseLearnerProfile(badConcept), null);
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

test("applyLabCheckEvent is idempotent for a replayed event", () => {
  const event = {
    checkId: "c1",
    title: "Check",
    passed: true,
    at: "2026-01-01T10:01:00.000Z",
  };
  const once = applyLabCheckEvent(emptyProfile("ws_abc", NOW), event);
  const twice = applyLabCheckEvent(once, event);
  assert.deepEqual(twice, once);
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

test("applyProfileDelta promotes to mastered only after two passes", () => {
  const at = "2026-01-01T11:00:00.000Z";
  const delta = { practiced: ["File permissions"], mastered: ["File permissions"], misconceptions: [], resolved: [] };
  const first = applyProfileDelta(emptyProfile("ws_abc", NOW), delta, at);
  assert.equal(first.concepts[0]?.level, "practiced");
  const second = applyProfileDelta(first, delta, "2026-01-02T11:00:00.000Z");
  assert.equal(second.concepts[0]?.level, "mastered");
  assert.equal(second.concepts[0]?.passes, 2);
});

test("applyProfileDelta is idempotent for the same batch timestamp", () => {
  const at = "2026-01-01T11:00:00.000Z";
  const delta = { practiced: ["Permessi"], mastered: [], misconceptions: ["chmod 777 is safe"], resolved: [] };
  const once = applyProfileDelta(emptyProfile("ws_abc", NOW), delta, at);
  const twice = applyProfileDelta(once, delta, at);
  assert.deepEqual(twice, once);
});

test("applyProfileDelta tracks and resolves misconceptions, and caps them", () => {
  const at = "2026-01-01T11:00:00.000Z";
  let p = applyProfileDelta(emptyProfile("ws_abc", NOW), {
    practiced: [],
    mastered: [],
    misconceptions: ["chmod 777 is safe"],
    resolved: [],
  }, at);
  assert.equal(p.misconceptions[0]?.count, 1);
  p = applyProfileDelta(p, { practiced: [], mastered: [], misconceptions: [], resolved: ["chmod 777 is safe"] }, "2026-01-02T11:00:00.000Z");
  assert.equal(p.misconceptions[0]?.resolved, true);

  for (let i = 0; i < MAX_MISCONCEPTIONS + 3; i++) {
    p = applyProfileDelta(p, { practiced: [], mastered: [], misconceptions: [`idea ${i}`], resolved: [] }, new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString());
  }
  assert.equal(p.misconceptions.length, MAX_MISCONCEPTIONS);
});

test("applyProfileDelta caps concepts and redacts concept labels", () => {
  let p = emptyProfile("ws_abc", NOW);
  for (let i = 0; i < MAX_CONCEPTS + 4; i++) {
    p = applyProfileDelta(p, { practiced: [`topic ${i}`], mastered: [], misconceptions: [], resolved: [] }, new Date(Date.UTC(2026, 2, 1, 0, i)).toISOString());
  }
  assert.equal(p.concepts.length, MAX_CONCEPTS);
  const secret = applyProfileDelta(p, { practiced: ["token=abc123 setup"], mastered: [], misconceptions: [], resolved: [] }, "2026-04-01T00:00:00.000Z");
  assert.ok(!secret.concepts.some((c) => c.label.includes("abc123")));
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
    assert.equal(parseLearnerProfile(raw)?.version, 1);
  });
});

test("secrets are redacted before they reach disk", async () => {
  await withDataDir(async (dir) => {
    await updateProfile(dir, "ws_abc", NOW, (p) =>
      applyProfileDelta(p, { practiced: [], mastered: [], misconceptions: ["password=hunter2 is fine"], resolved: [] }, NOW),
    );
    const onDisk = await readFile(profilePath(dir, "ws_abc"), "utf8");
    assert.ok(!onDisk.includes("hunter2"));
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
