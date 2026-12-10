export type RetryErrorReason = "busy" | "pending" | "unresolved-tools" | "not-resendable";

export type RetryDecision =
  | { action: "run" }
  | { action: "resend" }
  | { action: "error"; reason: RetryErrorReason };

export interface RetryHistory {
  status: "idle" | "running" | "waiting" | "error" | "interrupted";
  pending: readonly unknown[];
  messages: readonly unknown[];
}

function roleOf(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const role: unknown = Reflect.get(message, "role");
  return typeof role === "string" ? role : undefined;
}

function hasToolCall(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const content: unknown = Reflect.get(message, "content");
  return Array.isArray(content) && content.some((part) => typeof part === "object" && part !== null && Reflect.get(part, "type") === "toolCall");
}

/** The failed turn is [user, assistant without tool calls]: the only shape a resend can repeat faithfully. */
function endsWithFailedAnswer(messages: readonly unknown[]): boolean {
  const last = messages[messages.length - 1];
  return roleOf(last) === "assistant" && !hasToolCall(last) && roleOf(messages[messages.length - 2]) === "user";
}

/**
 * Decides how "Riprova" restarts the last turn from the persisted history.
 * A resend appends a second user turn after the failed assistant message; the SDK cannot drop messages,
 * so it is allowed only when that message directly follows the user message it answers.
 */
export function decideRetry(history: RetryHistory): RetryDecision {
  if (history.status === "running") return { action: "error", reason: "busy" };
  if (history.pending.length > 0 || history.status === "waiting") return { action: "error", reason: "pending" };
  const last = history.messages[history.messages.length - 1];
  const role = roleOf(last);
  if (role === "user" || role === "toolResult") return { action: "run" };
  if (role === "assistant" && hasToolCall(last)) return { action: "error", reason: "unresolved-tools" };
  if (endsWithFailedAnswer(history.messages)) return { action: "resend" };
  return { action: "error", reason: "not-resendable" };
}

export interface ProjectedRetryMessage {
  role: string;
  toolCalls?: readonly { outcome?: { status: string } }[];
  failed?: true;
}

/**
 * Frontend mirror of decideRetry over projected messages: what «Riprova» would do, or "none" when it cannot work.
 * Projection merges a tool continuation into one assistant message, so a tool-carrying message is a dead end
 * when a call has no result yet (unresolved-tools) or the run failed after its tool results (not-resendable).
 */
export function retryPathOf(messages: readonly ProjectedRetryMessage[]): "run" | "resend" | "none" {
  const last = messages[messages.length - 1];
  if (!last) return "none";
  if (last.role === "user") return "run";
  const toolCalls = last.toolCalls ?? [];
  if (toolCalls.length > 0) {
    if (last.failed === true) return "none";
    return toolCalls.some((call) => call.outcome?.status === "running") ? "none" : "run";
  }
  return messages[messages.length - 2]?.role === "user" ? "resend" : "none";
}

export function retryErrorMessage(reason: RetryErrorReason): string {
  switch (reason) {
    case "unresolved-tools":
      return "La risposta precedente si è interrotta durante l’uso di uno strumento: scrivi un nuovo messaggio o cancella la chat.";
    case "not-resendable":
      return "Non posso ripetere questa risposta: scrivi un nuovo messaggio.";
    default:
      return "Non posso riprovare ora: attendi la fine della richiesta o rispondi alla conferma in sospeso.";
  }
}

export function isRetryDeadEnd(reason: unknown): boolean {
  return reason === "unresolved-tools" || reason === "not-resendable";
}
