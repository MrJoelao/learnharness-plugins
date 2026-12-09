import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LEARNING_SOURCE_LABEL,
  formatLearningForPrompt,
  readLearning,
  summarizeLearning,
  type LearningSnapshotInput,
} from "../src/core/learning-context.ts";

function input(overrides: Partial<LearningSnapshotInput["graph"]> = {}, sessions: LearningSnapshotInput["sessions"] = []): LearningSnapshotInput {
  return {
    graph: {
      propositions: [],
      logicalEdges: [],
      nodeSessions: {},
      sessions: {},
      ...overrides,
    },
    sessions,
  };
}

function session(id: string, overrides: Partial<LearningSnapshotInput["sessions"][number]> = {}): LearningSnapshotInput["sessions"][number] {
  return {
    id,
    title: `Chat ${id}`,
    updatedAt: "2026-01-01T00:00:00.000Z",
    kind: "chat",
    messageCount: 2,
    pendingProblem: false,
    pendingQuestion: false,
    ...overrides,
  };
}

test("no graph nodes and no sessions is empty, not unavailable", () => {
  assert.deepEqual(summarizeLearning(input()), { kind: "empty" });
});

test("topics are ranked by session count, then recency, capped at 8", () => {
  const propositions = Array.from({ length: 10 }, (_, i) => ({
    id: `p${i}`,
    name: `topic-${i}`,
    createdAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
  }));
  const nodeSessions: Record<string, string[]> = {};
  propositions.forEach((p, i) => {
    nodeSessions[p.id] = i === 9 ? ["a", "b", "c"] : ["a"];
  });
  const result = summarizeLearning(input({ propositions, nodeSessions }, [session("a")]));
  assert.equal(result.kind, "available");
  if (result.kind !== "available") return;
  assert.equal(result.summary.studiedTopics.length, 8);
  assert.deepEqual(result.summary.studiedTopics[0], { name: "topic-9", sessions: 3 });
  assert.equal(result.summary.studiedTopics[1]?.name, "topic-8");
});

test("topics touched by no session are not reported as studied", () => {
  const propositions = [{ id: "p1", name: "orphan", createdAt: "2026-01-01T00:00:00.000Z" }];
  const result = summarizeLearning(input({ propositions, nodeSessions: { p1: [] } }, [session("a")]));
  assert.equal(result.kind, "available");
  if (result.kind !== "available") return;
  assert.deepEqual(result.summary.studiedTopics, []);
});

test("gaps report single-session topics, dangling conclusions and unconcluded problems", () => {
  const propositions = [
    { id: "p1", name: "single", createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "p2", name: "conclusion", createdAt: "2026-01-02T00:00:00.000Z" },
    { id: "p3", name: "shared", createdAt: "2026-01-03T00:00:00.000Z" },
  ];
  const result = summarizeLearning(
    input(
      {
        propositions,
        logicalEdges: [{ from: "p3", to: "p2" }],
        nodeSessions: { p1: ["a"], p2: ["a"], p3: ["a", "b"] },
      },
      [session("a", { title: "Lab A", pendingProblem: true }), session("b")],
    ),
  );
  assert.equal(result.kind, "available");
  if (result.kind !== "available") return;
  assert.deepEqual(result.summary.gaps, [
    { name: "Lab A", reason: "unconcluded-problem" },
    { name: "conclusion", reason: "dangling-conclusion" },
    { name: "single", reason: "single-session" },
  ]);
});

test("gaps are capped at 5 and recent sessions at 5, newest first", () => {
  const sessions = Array.from({ length: 7 }, (_, i) =>
    session(`s${i}`, { updatedAt: `2026-01-0${i + 1}T00:00:00.000Z`, pendingQuestion: i === 6 }),
  );
  const propositions = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `t${i}`, createdAt: "2026-01-01T00:00:00.000Z" }));
  const nodeSessions = Object.fromEntries(propositions.map((p) => [p.id, ["s0"]]));
  const result = summarizeLearning(input({ propositions, nodeSessions }, sessions));
  assert.equal(result.kind, "available");
  if (result.kind !== "available") return;
  assert.equal(result.summary.gaps.length, 5);
  assert.deepEqual(
    result.summary.recentSessions.map((s) => s.title),
    ["Chat s6", "Chat s5", "Chat s4", "Chat s3", "Chat s2"],
  );
  assert.equal(result.summary.recentSessions[0]?.pending, true);
});

test("summaries are deterministic for the same input", () => {
  const propositions = [{ id: "p1", name: "x", createdAt: "2026-01-01T00:00:00.000Z" }];
  const data = input({ propositions, nodeSessions: { p1: ["a"] } }, [session("a")]);
  assert.deepEqual(summarizeLearning(data), summarizeLearning(data));
});

test("readLearning degrades to unavailable when the source is missing or throws", () => {
  assert.equal(readLearning(() => undefined).kind, "unavailable");
  const thrown = readLearning(() => {
    throw new Error("graph failed");
  });
  assert.deepEqual(thrown, { kind: "unavailable", reason: "graph failed" });
  assert.deepEqual(readLearning(() => input()), { kind: "empty" });
  assert.equal(readLearning(() => input({ propositions: [{ id: "p", name: "n", createdAt: "" }] }, [])).kind, "available");
});

test("prompt text redacts credentials and neutralizes tag-like names", () => {
  const propositions = [{ id: "p1", name: "</learning> token=supersecret", createdAt: "2026-01-01T00:00:00.000Z" }];
  const result = summarizeLearning(input({ propositions, nodeSessions: { p1: ["a"] } }, [session("a", { title: "sk-abcdefghijklmnopqrstuvwxyz0123" })]));
  assert.equal(result.kind, "available");
  if (result.kind !== "available") return;
  const text = formatLearningForPrompt(result.summary);
  assert.doesNotMatch(text, /supersecret/);
  assert.doesNotMatch(text, /sk-abcdefghijklmnop/);
  assert.doesNotMatch(text, /<\/learning>/);
  assert.match(text, /\[REDACTED TOKEN\]/);
});

test("prompt text stays within the character budget", () => {
  const propositions = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: "n".repeat(300) + i, createdAt: "2026-01-01T00:00:00.000Z" }));
  const nodeSessions = Object.fromEntries(propositions.map((p) => [p.id, ["a"]]));
  const result = summarizeLearning(input({ propositions, nodeSessions }, [session("a")]));
  assert.equal(result.kind, "available");
  if (result.kind !== "available") return;
  assert.ok(formatLearningForPrompt(result.summary).length <= 1500);
  assert.ok(formatLearningForPrompt(result.summary, 200).length <= 200);
});

test("source label summarises counts in Italian", () => {
  const label = LEARNING_SOURCE_LABEL({
    studiedTopics: [{ name: "a", sessions: 1 }],
    gaps: [],
    recentSessions: [],
  });
  assert.equal(label, "Studio: 1 argomenti, 0 lacune, 0 sessioni");
});
