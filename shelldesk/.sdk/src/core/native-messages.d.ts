/**
 * THE NATIVE MESSAGE RECORD (Wave B, owner-approved 2026-09-26): chat
 * records store pi's own message shapes — the exact history the agent
 * loop builds — instead of AI-SDK UIMessages. Provider, model, usage,
 * stopReason, and thinking signatures are stamped by pi itself; replay is
 * `state.messages = record.messages` + `continue()` — the record IS the
 * agent state.
 *
 * WHY pi MESSAGES LACK OUR `id`: pi's session format gives every ENTRY an
 * id, never the message. This app needs a per-message id for client
 * identity (React keys, append-only adoption, the continuation seam), so
 * every record message carries ONE extra field — `id` — alongside the
 * native shape. `toLlmMessages` strips it at the wire: the provider never
 * sees it (verified single site, below).
 *
 * UI-ONLY CONTENT (owner ruling, fork 1 + the plan's custom-message
 * taxonomy): the probe→teach handoff, sub-agent steers,
 * and plan blocks are LhMarkerMessage — this app's declaration-merged
 * member of pi-agent-core's CustomAgentMessages extension point, shaped
 * exactly like pi's own CustomMessage ({role:"custom", customType,
 * content, display, details}). ONE seam — toLlmMessages, wired as the
 * agent's convertToLlm — owns every model-facing decision: markers
 * flatten to their canonical user text (single-sourced in
 * core/contracts), plan blocks are UI-only and filtered, and dangling
 * tool calls (an aborted turn) get the interrupted-result synthesis the
 * provider protocol demands.
 *
 * Answers (fork 1, owner 2026-09-26): the learner's answer IS the tool
 * call's ToolResultMessage — appended natively at answer time. The
 * synthetic "question posed" placeholder is an in-memory loop device
 * (Wave A's terminate) and is never persisted: the record ends at the
 * unanswered call in the pose→answer window, where no turn can run (the
 * question gate holds steers; a POST would 409).
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { PluginQuestionOccurrence, PluginQuestionOccurrenceMap } from "./plugin-questions.ts";
import type { WidgetAnswer } from "./widget-answer.ts";
export { INTERRUPTED_TEXT, toLlmMessages } from "./native-messages/llm-projection.ts";
export { isNeutralTailMarker, isSideQuestionMarker, nativeAnswerContent, nativeInlineImageContent } from "./native-messages/record-primitives.ts";
export { PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL, activeProblemOf, activeProblemOccurrenceOf, modelSolutionForConclude, pendingProblemDismissalOf, practiceProblemForCall, problemInputForConclude } from "./native-messages/problem-scan.ts";
export { danglingPluginQuestionOf, danglingQuestionOf, hasUnresolvedQuestion, malformedQuestionsOf, nativePoseBlocked, nativeSubmissionDraftKey, pendingPluginQuestionOf, pendingQuestionOf, pluginQuestionCallsOf, pluginQuestionResultMatches, questionCallsOf } from "./native-messages/question-calls.ts";
export type { PluginQuestionCall, QuestionCall } from "./native-messages/question-calls.ts";
export { nativeInputCause, reconstructRequestCause } from "./native-messages/input-cause.ts";
export type { NativeInputCause, ReconstructedCause, RequestCause } from "./native-messages/input-cause.ts";
export { endsInDismissal, endsInQuestionRecovery, hasProbeDone, needsContinuation, probeDoneResultIds, probeHandoffOwed } from "./native-messages/continuation.ts";
/**
 * The app's custom message (declaration-merged into pi-agent-core's
 * CustomAgentMessages below). Shaped like pi's own CustomMessage —
 * `content` is the MODEL-facing text (single-sourced in core/contracts,
 * never fake human speech), `details` is the UI payload (never
 * model-visible), `display` marks messages the UI renders (our projection
 * keys rendering on customType; the flag documents intent).
 */
export interface LhMarkerMessage {
    /** Record identity (pi messages carry no id — see the file header). */
    id: string;
    role: "custom";
    customType: "graph-context" | "probe-handoff" | "check-continuation" | "subagent-steer" | "subagent-abort" | "plan-block" | "practice-thinking" | "plugin-problem-submission" | "practice-next" | "problem-dismissed" | "compaction" | "side-question" | "side-question-told";
    /** The model-facing text ("" for plan blocks — UI-only). */
    content: string;
    display: boolean;
    /** Per-customType UI payload. Practice-thinking images also project to
     * native model blocks; its content string remains the text authority. */
    details: unknown;
    timestamp: number;
}
declare module "@earendil-works/pi-agent-core" {
    interface CustomAgentMessages {
        lhMarker: LhMarkerMessage;
    }
}
/** A record message: a native pi message (or our marker) plus the record id. */
export type LhMessage = (UserMessage | AssistantMessage | ToolResultMessage | LhMarkerMessage) & {
    id: string;
    /** CLI-reported effective context budget, not a catalog model maximum.
     * App-only metadata: never transmitted as provider/model message content. */
    cliContextWindow?: number;
    /** Antigravity ACP usage_update.used: actual context occupancy, separate
     * from cumulative prompt usage. App-only metadata; not model input. */
    cliContextUsed?: number;
    /** Host-owned occurrence annotations, never model input. */
    lhQuestions?: PluginQuestionOccurrenceMap;
    /** Exact binding for genuine plugin-question results (details stays public envelope). */
    lhQuestionOccurrence?: PluginQuestionOccurrence;
};
/** Latest response only: never borrow an older process/model's window when
 * a fresh response has no metadata. Compaction invalidates the old report. */
export declare function cliContextWindowOf(messages: readonly LhMessage[]): {
    model: string;
    tokens: number;
} | null;
/** A record message list is assignable to the agent's context — that IS
 *  the replay (ui-stream/chat-handler assign it to initialState.messages). */
export declare function asAgentMessages(messages: readonly LhMessage[]): AgentMessage[];
export declare const SEND_TO_USER_TOOL = "send_to_user";
/** Teach question tools that carry their own lesson: the prose leading into
 * the question rides inside the call, so the question is always the last
 * thing the response emits (a model that closes its answer after prose can
 * no longer call a tool). */
export declare const LESSON_QUESTION_TOOLS: readonly ["quiz", "explain", "widget_check"];
/** The learner-facing prose a tool call carries, without changing the native
 * call: `send_to_user`'s message, or a teach question's `lesson`. Also
 * accepts partial arguments while streaming; malformed/empty inputs carry no
 * prose. This projection is independent of the currently selected model. */
export declare function callProse(block: unknown): string | undefined;
/** Learner-facing prose, in content order. Only prose-carrying calls join
 * ordinary text here — thinking and all other tool inputs stay out.
 * Shared by coverage/extraction and Markdown; native history stays intact. */
export declare function userFacingTextOf(content: unknown, failedOutputCalls?: ReadonlySet<string>): string[];
/** Failed prose-carrying calls remain retry context, not delivered teaching:
 * a rejected call never reached the learner. Truncated calls can have
 * valid-looking partial arguments. Failed/aborted generations do not
 * execute their calls at all, so may have no result. */
export declare function failedOutputCallIds(messages: readonly LhMessage[]): ReadonlySet<string>;
/** The app-wide message id shape (same as the UIMessage-era mint). */
export declare function newMessageId(): string;
/** A learner-authored user message (text input, verdict note). */
export declare function newUserMessage(text: string, images?: readonly ImageContent[]): LhMessage & UserMessage;
/** A steered user message (mid-turn composer steering, owner 2026-10-03):
 *  a plain user message with the CLIENT-minted steer id — the same object
 *  rides agent.steer(), the live stream's message events, and the settled
 *  record, so the optimistic queued indicator and the transcript card
 *  upsert by one identity. */
export declare function newUserSteer(text: string, id: string, images?: readonly ImageContent[]): LhMessage & UserMessage;
/** The learner's answer — the question call's tool result (fork 1).
 *  TWO AUDIENCES (owner, tool-result diet 2026-10-02): the MODEL sees the
 *  compact learner-only record (compactAnswerForModel — the call's own
 *  arguments already carry the question/options/explanation/commitment;
 *  restating them doubled every answer's tokens), while `details` keeps
 *  the FULL graded QuestionAnswerData for the record and the UI. */
export declare function newAnswerResult(toolCallId: string, toolName: string, answer: unknown, next?: string): LhMessage & ToolResultMessage;
/** The probe→teach handoff wake: scaffolding, not speech — the model reads
 *  HANDOFF_TEXT, the UI renders the quiet system line. */
export declare function newHandoffMessage(chatId: string): LhMarkerMessage;
/** The hidden second request when a lesson ends on plain text without its
 *  owed check: model-facing scaffolding only. No view case renders it. */
export declare const CHECK_CONTINUATION_TEXT = "Continue: pose the graded question this step owes by calling quiz or explain.";
export declare function newCheckContinuationMessage(): LhMarkerMessage;
/** The plan presentation block: pure UI history (a frozen snapshot), no
 *  model face — toLlmMessages filters it. `planCallId` keys idempotent
 *  emission (one block per successful plan_init call). */
export declare function newPlanBlockMessage(planCallId: string, block: unknown): LhMarkerMessage;
/** One picked proposition of the graph-context marker (the learner's map
 *  pick — name + statement as the learner SAW them at pick time). */
export interface GraphContextPick {
    id: string;
    name: string;
    statement: string;
}
/** The session's map context (owner, 2026-10-04): a SEPARATE custom
 *  message BEFORE the learner's first user message — the picked
 *  propositions plus the reasoning chains among them (pre-formatted
 *  lines, formatChainLine shape). The model reads `content` (flattened
 *  to a user message by toLlmMessages like every marker); `details`
 *  feeds the transcript's collapsible GraphContextCard. No more seed
 *  text glued into the first prompt. */
export declare function newGraphContextMessage(picks: readonly GraphContextPick[], chains: readonly string[]): LhMarkerMessage;
/** The learner's thinking submission (ONE send lane, owner round
 *  2026-10-05): the register is no longer declared by a button — the
 *  model READS the text to tell working traces from claimed answers. The
 *  content label is the single "Your thinking"; `details` keeps the raw
 *  payload for the transcript card. One problem may carry many
 *  submissions. */
export declare function newThinkingMessage(problemCallId: string, text: string, images?: readonly ImageContent[], widgetAnswer?: WidgetAnswer): LhMarkerMessage;
/** The learner's explicit move-on signal (owner round 16): appended by
 *  the next input (the composer band's chip, or Enter on an empty
 *  composer during the between-problems pause). The content is the
 *  single-sourced NEXT_PROBLEM_TEXT — the model's unambiguous go-ahead;
 *  the transcript renders its own compact line off the marker (never
 *  the content). */
export declare function newNextMessage(): LhMarkerMessage;
/** The problem-dismissal marker (ask-style discard, owner 2026-10-04):
 *  UI-ONLY — toLlmMessages filters it. The model's face arrives later, at
 *  the user's next input, as the synthesized conclude pair
 *  (concludedByDismissalPair below) — the agent sees the dismissal as a
 *  conclude call it "made" with outcome "dismissed", so the slot-freed
 *  state and the dismissal read through the one vocabulary it owns. */
export declare function newProblemDismissedMarker(problemCallId: string): LhMarkerMessage;
/** The dismissal's deferred conclude (owner ruling 2026-10-04): the pair
 *  prepended to the user's NEXT input — a synthetic assistant message
 *  carrying a conclude call (outcome "dismissed") plus its ack result, so
 *  both the record and the model context read the problem as concluded
 *  by dismissal, slot freed. Pure; ids are deterministic off the problem
 *  call id (idempotent shape — the pending-dismissal gate guarantees the
 *  pair appends at most once per marker). */
export declare function concludedByDismissalPair(problemCallId: string): [LhMessage & AssistantMessage, LhMessage & ToolResultMessage];
/** The widget answer of the learner's newest submission on a problem, or undefined when none carried one. */
export declare function lastWidgetAnswerOf(messages: readonly LhMessage[], problemCallId: string): WidgetAnswer | undefined;
/** Current learner-facing AGY poses, retaining exact historical owner IDs.
 * Native continuation authority is checked by the host against its ref. */
export declare function nativePoseSources(messages: readonly LhMessage[]): (LhMessage & AssistantMessage)[];
/** Every toolResult id in the record — answer-event validation (the call
 *  must be a DANGLING question call, not an already-answered one). */
export declare function answeredCallIds(messages: readonly LhMessage[]): Set<string>;
