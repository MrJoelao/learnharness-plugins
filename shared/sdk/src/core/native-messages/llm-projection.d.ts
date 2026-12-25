/**
 * AgentMessage[] → the provider wire: the agent's convertToLlm, the ONE
 * place model-facing decisions live (see the header of ../native-messages.ts).
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
/** The hard-invariant wording for an aborted turn's unanswered calls —
 *  carried over verbatim from the pre-native era so the model's view
 *  never drifted. */
export declare const INTERRUPTED_TEXT = "The question was interrupted \u2014 the learner never answered; continue without holding a result for it.";
/**
 * AgentMessage[] → the provider wire (the agent's convertToLlm — required
 * by pi-agent-core's loop config, the ONE place model-facing decisions
 * live):
 *
 * - user / assistant / toolResult pass through VERBATIM — signatures,
 *   usage, provider stamps all native — minus our record-`id` field.
 * - markers flatten to a user message carrying their content (the
 *   canonical text single-sourced in core/contracts); plan blocks are
 *   UI-only and filtered.
 * - dangling calls from successfully generated assistant messages (for
 *   example, an unanswered question) get a synthesized interrupted result.
 *   Error/aborted generations do not: Pi drops those assistant messages,
 *   so manufacturing their results would leave orphan results on the wire.
 *
 * Contract (pi-agent-core): never throws — an unknown shape passes
 * through untouched rather than killing the loop.
 */
export declare function toLlmMessages(messages: readonly AgentMessage[]): Message[];
