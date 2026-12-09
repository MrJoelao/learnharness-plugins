/**
 * Learning context: a compact, read-only summary of the app's learning graph for the assistant prompt.
 * Pure. Consumes a structural snapshot, never the SDK, so it is testable without the host.
 *
 * Gaps are heuristics, not mastery. The SDK has no mastery data.
 */
import { redactSensitiveText } from "./redact.ts";

export interface LearningGraphInput {
  propositions: readonly { id: string; name: string; createdAt: string }[];
  logicalEdges: readonly { from: string; to: string }[];
  nodeSessions: Readonly<Record<string, readonly string[]>>;
  sessions: Readonly<Record<string, string>>;
}

export interface LearningSessionInput {
  id: string;
  title: string;
  updatedAt: string;
  kind: string;
  messageCount: number;
  pendingProblem: boolean;
  pendingQuestion: boolean;
}

export interface LearningSnapshotInput {
  graph: LearningGraphInput;
  sessions: readonly LearningSessionInput[];
}

export type LearningGapReason = "single-session" | "unconcluded-problem" | "dangling-conclusion";

export interface LearningSummary {
  studiedTopics: readonly { name: string; sessions: number }[];
  gaps: readonly { name: string; reason: LearningGapReason }[];
  recentSessions: readonly { title: string; updatedAt: string; pending: boolean }[];
}

export type LearningRead =
  | { kind: "available"; summary: LearningSummary }
  | { kind: "empty" }
  | { kind: "unavailable"; reason: string };

export interface LearningLimits {
  topics: number;
  gaps: number;
  recent: number;
}

const DEFAULT_LIMITS: LearningLimits = { topics: 8, gaps: 5, recent: 5 };
const NAME_MAX_CHARS = 120;
const PROMPT_MAX_CHARS = 1500;

export function summarizeLearning(input: LearningSnapshotInput, limits: LearningLimits = DEFAULT_LIMITS): LearningRead {
  const { graph, sessions } = input;
  if (graph.propositions.length === 0 && sessions.length === 0) return { kind: "empty" };

  const touched = graph.propositions
    .map((proposition) => ({ proposition, chats: [...new Set(graph.nodeSessions[proposition.id] ?? [])] }))
    .filter((entry) => entry.chats.length > 0)
    .sort(
      (a, b) =>
        b.chats.length - a.chats.length ||
        compareDesc(a.proposition.createdAt, b.proposition.createdAt) ||
        compareAsc(a.proposition.name, b.proposition.name),
    );

  const conclusionTargets = new Set(graph.logicalEdges.map((edge) => edge.to));
  const withOutgoing = new Set(graph.logicalEdges.map((edge) => edge.from));
  const topicGaps = touched.flatMap(({ proposition, chats }): { name: string; reason: LearningGapReason }[] => {
    if (chats.length !== 1) return [];
    const dangling = conclusionTargets.has(proposition.id) && !withOutgoing.has(proposition.id);
    return [{ name: proposition.name, reason: dangling ? "dangling-conclusion" : "single-session" }];
  });

  const byRecency = [...sessions].sort(
    (a, b) => compareDesc(a.updatedAt, b.updatedAt) || compareAsc(a.id, b.id),
  );
  const problemGaps = byRecency
    .filter((session) => session.pendingProblem)
    .map((session) => ({ name: session.title, reason: "unconcluded-problem" as const }));

  return {
    kind: "available",
    summary: {
      studiedTopics: touched
        .slice(0, limits.topics)
        .map(({ proposition, chats }) => ({ name: proposition.name, sessions: chats.length })),
      gaps: [...problemGaps, ...topicGaps].slice(0, limits.gaps),
      recentSessions: byRecency
        .slice(0, limits.recent)
        .map((session) => ({
          title: session.title,
          updatedAt: session.updatedAt,
          pending: session.pendingQuestion || session.pendingProblem,
        })),
    },
  };
}

/** Wraps a source accessor. The accessor may throw or be absent (no learning data). Never throws. */
export function readLearning(load: () => LearningSnapshotInput | undefined): LearningRead {
  let input: LearningSnapshotInput | undefined;
  try {
    input = load();
  } catch (error) {
    return { kind: "unavailable", reason: error instanceof Error ? error.message : "learning source failed" };
  }
  if (!input) return { kind: "unavailable", reason: "learning source not available" };
  return summarizeLearning(input);
}

/** Model-facing text. Names are redacted, length-capped and tag-neutralized; output stays within maxChars. */
export function formatLearningForPrompt(summary: LearningSummary, maxChars: number = PROMPT_MAX_CHARS): string {
  const lines: string[] = [];
  if (summary.studiedTopics.length > 0) {
    lines.push("Studied topics:");
    for (const topic of summary.studiedTopics) lines.push(`- ${cleanName(topic.name)} (${topic.sessions} sessions)`);
  }
  if (summary.gaps.length > 0) {
    lines.push("Possible gaps (heuristic):");
    for (const gap of summary.gaps) lines.push(`- ${cleanName(gap.name)}: ${gap.reason}`);
  }
  if (summary.recentSessions.length > 0) {
    lines.push("Recent sessions:");
    for (const session of summary.recentSessions) {
      lines.push(`- ${cleanName(session.title)} (${session.updatedAt})${session.pending ? " [pending]" : ""}`);
    }
  }
  return fitLines(lines, maxChars);
}

export const LEARNING_SOURCE_LABEL = (summary: LearningSummary): string =>
  `Studio: ${summary.studiedTopics.length} argomenti, ${summary.gaps.length} lacune, ${summary.recentSessions.length} sessioni`;

function cleanName(name: string): string {
  return redactSensitiveText(name).slice(0, NAME_MAX_CHARS).replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fitLines(lines: readonly string[], maxChars: number): string {
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    const next = length + (kept.length > 0 ? 1 : 0) + line.length;
    if (next > maxChars) break;
    kept.push(line);
    length = next;
  }
  // A heading with no items below it is noise; drop it.
  while (kept.at(-1)?.endsWith(":")) kept.pop();
  return kept.join("\n");
}

function compareDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

function compareAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
