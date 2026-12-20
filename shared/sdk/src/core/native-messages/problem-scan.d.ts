/**
 * Native practice-problem scans: which problem call is active, what the
 * agent filled into it, and whether a dismissal still waits for its
 * conclude synthesis. Pure reads over the record.
 */
import { type PluginProblemSnapshot } from "../plugin-problems.ts";
import type { PluginSubmissionOccurrence } from "../plugin-submissions.ts";
import type { LhMessage } from "../native-messages.ts";
/** The practice agent's two tools (the conclude-before-next-problem gate's
 *  vocabulary — the tool-execute layer owns the tools themselves). */
export declare const PRACTICE_PROBLEM_TOOL = "problem";
export declare const PRACTICE_CONCLUDE_TOOL = "conclude";
type ProblemInput = {
    statement?: unknown;
    mode?: unknown;
    target?: unknown;
    modelSolution?: unknown;
};
/** Common practice pose recognition, independent of the currently enabled plugins. */
export declare function practiceProblemForCall(messages: readonly LhMessage[], occurrence: PluginSubmissionOccurrence): {
    input: unknown;
    pluginProblem?: PluginProblemSnapshot;
} | null;
/** The conclusion reveals the solution committed by the newest clean pose
 * BEFORE this physical conclude call, never a later pose in the same batch.
 * Legacy conclude-only solutionReveal fallback remains owned by the card. */
export declare function modelSolutionForConclude(messages: readonly LhMessage[], concludeCallId: string): string | undefined;
/** The full pose-side fold (owner round 17, 2026-10-06 — observability):
 * EVERYTHING the agent filled into the problem call — mode, target ids,
 * statement, the committed solution — joined onto the conclude part so
 * the card's collapsible "agent's data" drawer renders pure. Same walk
 * and refusal law as the reveal: a pose the record never acked (a
 * refused call) folds nothing. */
export declare function problemInputForConclude(messages: readonly LhMessage[], concludeCallId: string): ProblemInput | undefined;
export declare function activeProblemOf(messages: readonly LhMessage[], 
/** Spoiler protection still considers an unresolved blocked pose private. */
includeBlocked?: boolean): {
    toolCallId: string;
    input: unknown;
    pluginProblem?: PluginProblemSnapshot;
} | null;
/** Exact source of the same clean activation selected by activeProblemOf. */
export declare function activeProblemOccurrenceOf(messages: readonly LhMessage[], includeBlocked?: boolean): PluginSubmissionOccurrence | null;
/** Is a problem-dismissal marker waiting for its conclude synthesis? The
 *  text/continue appends read this: the pair rides the user's next input
 *  (input-events). Newest-marker-wins scan: the first dismissal marker or
 *  conclude call from the end decides. */
export declare function pendingProblemDismissalOf(messages: readonly LhMessage[]): string | null;
export {};
