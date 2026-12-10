export interface TypingProbe {
  role: "user" | "assistant";
  text: string;
  hasRunningTool: boolean;
}

/**
 * The three-dot indicator stands in for "thinking" only. Once the answer shows
 * text or a running tool row, that content already signals activity.
 */
export function shouldShowTyping({ busy, last }: { busy: boolean; last: TypingProbe | undefined }): boolean {
  if (!busy) return false;
  if (!last || last.role === "user") return true;
  return last.text.trim() === "" && !last.hasRunningTool;
}
