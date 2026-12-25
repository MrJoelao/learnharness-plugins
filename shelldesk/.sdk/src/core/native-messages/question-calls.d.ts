/**
 * Native question scans: which question tool calls (builtin and plugin) the
 * record still owes the learner an answer for, and why a call is or is not
 * answerable. Pure reads over the record — nothing here appends.
 */
import { type PendingQuestion } from "../pending.ts";
import { type PluginQuestionAnnotationRead, type PluginQuestionOccurrence, type PluginQuestionSnapshot } from "../plugin-questions.ts";
import type { PluginSubmissionOccurrence } from "../plugin-submissions.ts";
import type { LhMessage } from "../native-messages.ts";
/** Match host results to the exact occurrence. Neither a reused native id,
 * a temporary ack nor an arbitrary result grants answer authority. */
export declare function pluginQuestionResultMatches(message: LhMessage, occurrence: PluginQuestionOccurrence, annotation: PluginQuestionAnnotationRead): boolean;
export interface PluginQuestionCall {
    occurrence: PluginQuestionOccurrence;
    annotation: Exclude<PluginQuestionAnnotationRead, {
        status: "absent";
    }>;
    status: "answerable" | "unreadable" | "attempt" | "failed" | "streaming";
    /** Present only when canonical saved authority parsed successfully. */
    snapshot?: PluginQuestionSnapshot;
}
/** A host terminal error is bound to the exact AGY assistant occurrence,
 * never an arbitrary later assistant or an unrelated provider's question. */
export declare function nativePoseErrorSnapshot(entry: LhMessage): boolean;
export declare function nativePoseBlocked(message: LhMessage, tail: readonly LhMessage[]): boolean;
export declare function pluginQuestionCallsOf(messages: readonly LhMessage[]): PluginQuestionCall[];
/** Saved authority only; no current registry/tool-name lookup or live ack. */
export declare function pendingPluginQuestionOf(messages: readonly LhMessage[]): PluginQuestionSnapshot | undefined;
export declare const danglingPluginQuestionOf: typeof pendingPluginQuestionOf;
/** The pending-question gate (findPendingToolCall's native twin): the
 *  NEWEST assistant message's FIRST answerable question-tool call with no
 *  result in the tail — never a failed generation or malformed fragment. */
export declare function danglingQuestionOf(messages: readonly LhMessage[]): {
    toolCallId: string;
    tool: string;
    input: unknown;
} | null;
/** Unique native call ids are stable even when a live message's local id is
 * replaced by its persisted stamp. Only colliding ids need an occurrence-
 * qualified draft/reset key; this never changes stored ids or the wire. */
export declare function nativeSubmissionDraftKey(messages: readonly LhMessage[], occurrence: Pick<PluginSubmissionOccurrence, "messageId" | "contentIndex" | "toolCallId">): string;
/** The same authority, retaining native boundaries for the client dock. */
export declare function pendingQuestionOf(messages: readonly LhMessage[]): PendingQuestion | null;
export interface QuestionCall extends Omit<PendingQuestion, "key"> {
    status: "streaming" | "answerable" | "malformed" | "failed";
}
/** Newest native assistant only; siblings remain in call order. No result
 * alone is NOT proof of a posed question: failed generations never execute
 * their calls, and older records can contain truncated/unvalidated inputs. */
export declare function questionCallsOf(messages: readonly LhMessage[]): QuestionCall[];
/** Background wakes must still wait for an explicit learner action when a
 * question is unusable. Releasing the composer is not permission to retry. */
export declare function hasUnresolvedQuestion(messages: readonly LhMessage[]): boolean;
/** Client placeholders are loop acknowledgements, not learner answers. */
export declare function malformedQuestionsOf(messages: readonly LhMessage[]): QuestionCall[];
