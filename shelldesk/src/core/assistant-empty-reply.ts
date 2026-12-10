import type { ProjectedAgentSnapshot } from "./agent-messages.ts";

export interface EmptyReplyProbe {
  status: ProjectedAgentSnapshot["status"];
  isLast: boolean;
  text: string;
}

/**
 * An answer that finished without text would otherwise vanish and look like nothing happened.
 * While the run is still going, the typing indicator covers it. After an error or interruption
 * the inline failure block explains the stop, so the plain note only covers a clean finish.
 */
export function shouldShowEmptyReplyNote({ status, isLast, text }: EmptyReplyProbe): boolean {
  return isLast && text.trim() === "" && status === "idle";
}
