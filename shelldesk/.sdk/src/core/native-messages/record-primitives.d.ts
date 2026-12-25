/**
 * Leaf helpers of the native record: tail-marker predicates, tool-result
 * id scans and the native content builders. They depend on nothing else in
 * the native-messages family, so every scan module can import them freely.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { PluginSubmissionImages } from "../plugin-submissions.ts";
import type { LhMessage } from "../native-messages.ts";
/** Side-question markers (#16) never change what the record's tail
 *  means: a closed side thread leaves a dismissal pause, a Retry, a
 *  recovery, or an owed continuation exactly as it found them. */
export declare function isSideQuestionMarker(m: LhMessage | AgentMessage | undefined): boolean;
/** Neutral record markers that never terminate or break a trailing tool-result
 *  batch: closed side threads, compaction dividers (which land between a posed
 *  question and its answer, or after a turn settles — #518), and UI-only plan
 *  blocks (which land after plan_init in a mixed plan_init + quiz batch). */
export declare function isNeutralTailMarker(m: LhMessage | AgentMessage | undefined): boolean;
export declare function tailIgnoringNeutralMarkers<T>(messages: readonly T[]): readonly T[];
/** The ids of every toolResult in the tail (for the dangling-call scan). */
export declare function resultIdsFrom(messages: readonly AgentMessage[]): Set<string>;
/** The ids of tool calls whose results are CLEAN (not errored) — the only
 *  calls that ever happened, per the honest-activation ruling. */
export declare function cleanToolCallIds(messages: readonly LhMessage[]): Set<string>;
/** Keep legacy text-only storage unchanged; explicit images become native blocks. */
export declare function nativeInlineImageContent(text: string, images?: readonly ImageContent[]): string | (TextContent | ImageContent)[];
/** Compact answer text is the sole text authority; labels identify image channels. */
export declare function nativeAnswerContent(answerText: string, images?: PluginSubmissionImages): ToolResultMessage["content"];
