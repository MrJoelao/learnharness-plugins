import { isRecord } from "./assistant-settings.ts";
import { projectAgentSnapshot, visibleMessages } from "./agent-messages.ts";

export const MAX_CHAT_TITLE_CHARS = 120;
export const MAX_CHAT_SEARCH_CHARS = 4000;

export interface ChatHistoryEntry {
  id: string;
  /** First question of the chat, on one line. */
  title: string;
  updatedAt: string;
  messageCount: number;
  /** Normalized text of the whole chat, matched by {@link filterChatHistory}. */
  searchText: string;
}

type SummarizableSnapshot = Parameters<typeof projectAgentSnapshot>[0] & { updatedAt: string };

export function normalizeSearchText(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** A chat the learner never wrote in has nothing to find again, so it has no entry. */
export function summarizeChat(snapshot: SummarizableSnapshot): ChatHistoryEntry | null {
  const messages = visibleMessages(projectAgentSnapshot({ ...snapshot, partial: null }).messages);
  const first = messages.find((message) => message.role === "user");
  if (!first) return null;
  const title = first.text.replace(/\s+/g, " ").trim().slice(0, MAX_CHAT_TITLE_CHARS);
  const searchText = normalizeSearchText(messages.map((message) => message.text).join(" ")).slice(0, MAX_CHAT_SEARCH_CHARS);
  return { id: snapshot.id, title, updatedAt: snapshot.updatedAt, messageCount: messages.length, searchText };
}

export function buildChatHistory(snapshots: readonly SummarizableSnapshot[]): ChatHistoryEntry[] {
  return snapshots
    .map(summarizeChat)
    .filter((entry): entry is ChatHistoryEntry => entry !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Every word of the query must appear somewhere in the chat, accents and case ignored. */
export function filterChatHistory(entries: readonly ChatHistoryEntry[], query: string): ChatHistoryEntry[] {
  const words = normalizeSearchText(query).split(" ").filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const haystack = `${normalizeSearchText(entry.title)} ${entry.searchText}`;
    return words.every((word) => haystack.includes(word));
  });
}

export function parseChatHistory(raw: unknown): ChatHistoryEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const entries: ChatHistoryEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const { id, title, updatedAt, messageCount, searchText } = item;
    if (typeof id !== "string" || typeof title !== "string" || typeof updatedAt !== "string"
      || typeof messageCount !== "number" || typeof searchText !== "string") return null;
    entries.push({ id, title, updatedAt, messageCount, searchText });
  }
  return entries;
}

const DAY_MS = 86_400_000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Short Italian label for when a chat was last used, read at a glance in a list. */
export function formatChatTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const time = date.getTime();
  if (Number.isNaN(time)) return "";
  const elapsed = now.getTime() - time;
  if (elapsed < 60_000) return "Adesso";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} min fa`;
  const clock = date.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (days <= 0) return `Oggi, ${clock}`;
  if (days === 1) return `Ieri, ${clock}`;
  if (days < 7) return date.toLocaleDateString("it-IT", { weekday: "long" });
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString("it-IT", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}
