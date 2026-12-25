/**
 * Who caused the newest model request: the learner (foreground) or an
 * automatic delivery (background). Native causes only — flattened user
 * roles, IDs' prefixes and prose confer no permission.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../native-messages.ts";
export type RequestCause = "foreground" | "background";
export type ReconstructedCause = RequestCause | "ambiguous";
export type NativeInputCause = "learner" | "automatic" | "neutral" | "unrecognizable";
export declare function nativeInputCause(message: AgentMessage, history: readonly AgentMessage[]): NativeInputCause;
/** Full persisted native record, including pre-compaction causes. Never guessed foreground. */
export declare function reconstructRequestCause(messages: readonly LhMessage[]): ReconstructedCause;
