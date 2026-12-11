import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChatHistory, filterChatHistory, formatChatTime, MAX_CHAT_TITLE_CHARS, parseChatHistory, summarizeChat } from "../src/core/chat-history.ts";

const base = { status: "idle" as const, pending: [], partial: null };
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

test("summarizeChat titles a chat with its first question, without injected context", () => {
  const entry = summarizeChat({
    ...base, id: "a", updatedAt: "2026-12-10T10:00:00.000Z",
    messages: [user("User question:\nPerché   nginx\nnon parte?\n\n<terminal_output>\nexit 1\n</terminal_output>"), assistant("Controlla la porta.")],
  });
  assert.deepEqual(entry, {
    id: "a", title: "Perché nginx non parte?", updatedAt: "2026-12-10T10:00:00.000Z", messageCount: 2,
    searchText: "perche nginx non parte? controlla la porta.",
  });
});

test("summarizeChat skips chats with no question and caps long titles", () => {
  assert.equal(summarizeChat({ ...base, id: "empty", updatedAt: "2026-12-10T10:00:00.000Z", messages: [] }), null);
  const long = summarizeChat({ ...base, id: "b", updatedAt: "2026-12-10T10:00:00.000Z", messages: [user("x".repeat(500))] });
  assert.equal(long?.title.length, MAX_CHAT_TITLE_CHARS);
});

test("buildChatHistory lists the most recently used chat first", () => {
  const history = buildChatHistory([
    { ...base, id: "old", updatedAt: "2026-12-01T10:00:00.000Z", messages: [user("Vecchia")] },
    { ...base, id: "blank", updatedAt: "2026-12-11T10:00:00.000Z", messages: [] },
    { ...base, id: "new", updatedAt: "2026-12-10T10:00:00.000Z", messages: [user("Nuova")] },
  ]);
  assert.deepEqual(history.map((entry) => entry.id), ["new", "old"]);
});

test("filterChatHistory matches every word anywhere in the chat, ignoring accents and case", () => {
  const history = buildChatHistory([
    { ...base, id: "ssh", updatedAt: "2026-12-10T10:00:00.000Z", messages: [user("Come configuro SSH?"), assistant("Modifica sshd_config e riavvia il servizio.")] },
    { ...base, id: "cron", updatedAt: "2026-12-09T10:00:00.000Z", messages: [user("Perché cron non è partito?")] },
  ]);
  assert.deepEqual(filterChatHistory(history, "").map((e) => e.id), ["ssh", "cron"]);
  assert.deepEqual(filterChatHistory(history, "  RIAVVIA ssh ").map((e) => e.id), ["ssh"]);
  assert.deepEqual(filterChatHistory(history, "perche").map((e) => e.id), ["cron"]);
  assert.deepEqual(filterChatHistory(history, "ssh cron"), []);
});

test("parseChatHistory accepts only well-formed entries", () => {
  const entry = { id: "a", title: "t", updatedAt: "2026-12-10T10:00:00.000Z", messageCount: 2, searchText: "t" };
  assert.deepEqual(parseChatHistory([entry]), [entry]);
  assert.equal(parseChatHistory({}), null);
  assert.equal(parseChatHistory([{ ...entry, messageCount: "2" }]), null);
});

test("formatChatTime reads like a person would say it", () => {
  const now = new Date(2026, 11, 11, 15, 30);
  const at = (...args: [number, number, number, number, number]) => new Date(...args).toISOString();
  assert.equal(formatChatTime(new Date(2026, 11, 11, 15, 29, 30).toISOString(), now), "Adesso");
  assert.equal(formatChatTime(at(2026, 11, 11, 15, 5), now), "25 min fa");
  assert.equal(formatChatTime(at(2026, 11, 11, 9, 7), now), "Oggi, 09:07");
  assert.equal(formatChatTime(at(2026, 11, 10, 22, 0), now), "Ieri, 22:00");
  assert.equal(formatChatTime(at(2026, 11, 7, 12, 0), now), "lunedì");
  assert.equal(formatChatTime(at(2026, 10, 2, 12, 0), now), "2 nov");
  assert.equal(formatChatTime(at(2025, 10, 2, 12, 0), now), "2 nov 2025");
  assert.equal(formatChatTime("not a date", now), "");
});
