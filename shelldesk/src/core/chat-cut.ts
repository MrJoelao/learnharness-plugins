interface RawEntry {
  role?: unknown;
  content?: unknown;
}

function roleAt(messages: readonly unknown[], index: number): unknown {
  const raw = messages[index];
  return typeof raw === "object" && raw !== null ? (raw as RawEntry).role : undefined;
}

/** An edit or a delete cuts right before a user message. */
export function isUserMessageCut(messages: readonly unknown[], count: number): boolean {
  return Number.isSafeInteger(count) && count >= 0 && roleAt(messages, count) === "user";
}

/** A branch keeps whole turns: it ends at the end of history or right before a user message. */
export function isTurnCut(messages: readonly unknown[], count: number): boolean {
  return Number.isSafeInteger(count) && count > 0 && (count === messages.length || roleAt(messages, count) === "user");
}

/** Tool call ids requested by the assistant messages in this history. */
export function toolCallIdsOf(messages: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const raw of messages) {
    if (typeof raw !== "object" || raw === null || (raw as RawEntry).role !== "assistant") continue;
    const content = (raw as RawEntry).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null) continue;
      const id: unknown = Reflect.get(part, "id");
      if (Reflect.get(part, "type") === "toolCall" && typeof id === "string") ids.add(id);
    }
  }
  return ids;
}

/**
 * Lab checks that still belong to a cut history. A check with no recorded call
 * cannot be placed, so it stays where it was and never follows a branch.
 */
export function checksWithin<T extends { toolCallId: string | null }>(entries: readonly T[], keptCalls: ReadonlySet<string>, keepUnplaced: boolean): T[] {
  return entries.filter((entry) => (entry.toolCallId === null ? keepUnplaced : keptCalls.has(entry.toolCallId)));
}
