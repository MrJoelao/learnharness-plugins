/**
 * The continuation fold (Wave D: the SDK's
 * lastAssistantMessageIsCompleteWithToolCalls, natively): does the record
 * END on un-consumed tool results, a dismissal pause, or an owed handoff.
 */
import type { LhMessage } from "../native-messages.ts";
/** The dismissal pause (owner design 2026-10-03, "A2"): the record ends
 *  in user dismissal — the session waits for the USER. While paused,
 *  nothing auto-wakes: the continuation fold demands nothing (below) and
 *  the wake pipeline holds job deliveries in the steer queue until the
 *  next send. Derived from the tail — no latch to persist or clear; any
 *  user message flips it off by changing the record. */
export declare function endsInDismissal(record: readonly LhMessage[]): boolean;
/** The recovery click authorizes its immediate replacement turn, not an
 * automatic restart if only the write-ahead error results survived. No new
 * stored latch: explicit input or replacement output changes this tail. */
export declare function endsInQuestionRecovery(record: readonly LhMessage[]): boolean;
export declare function probeDoneResultIds(messages: readonly LhMessage[]): Set<string>;
/** The probe→teach construction seam (chat-handler and the tool guard):
 *  only a concluded call plus a matching successful result means teach. */
export declare function hasProbeDone(messages: readonly LhMessage[]): boolean;
/** A clean conclusion at the tail owes the server's handoff, not an
 * automatic client continuation. A later learner answer still owes its
 * reaction, and a delivered handoff or subsequent turn ends this tail. */
export declare function probeHandoffOwed(record: readonly LhMessage[]): boolean;
/**
 * Does the record END on un-consumed tool results — a turn that stopped
 * after its tools ran (a job dispatch's ack, an aborted answer turn),
 * leaving the agent owing a continuation? This is the mount/sync
 * continuation seam's gate (chat.tsx): when true and nothing runs, the
 * client sends {type:"continue"} and the teacher picks up from the record.
 *
 * The pre-Wave-D client asked the SDK's
 * lastAssistantMessageIsCompleteWithToolCalls (last view message is
 * assistant; its last step's tool calls all output-available or
 * output-error; at least one). The native fold over the record: the last
 * message is a toolResult, and the results' OWNING assistant message has
 * at least one call, ALL of them answered (a dangling question — the
 * dock's domain — fails the all-answered rule and never fires a turn,
 * exactly as the SDK's every(output-available) did).
 */
export declare function needsContinuation(record: readonly LhMessage[]): boolean;
