import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryDocumentCache } from "../src/core/memory-document-cache.ts";
import { appendScrollback } from "../src/backend/terminal-manager.ts";

test("InMemoryDocumentCache evicts least recently used entries when exceeding maxBytes", () => {
  const cache = new InMemoryDocumentCache(10);
  const a = new Uint8Array([1, 2, 3, 4]).buffer;
  const b = new Uint8Array([5, 6, 7, 8]).buffer;
  const c = new Uint8Array([9, 10, 11, 12]).buffer;

  cache.set("ws", "a", a);
  cache.set("ws", "b", b);
  assert.equal(cache.bytesUsed, 8);

  // Touch "a" so "b" becomes LRU.
  assert.ok(cache.get("ws", "a"));
  cache.set("ws", "c", c);

  assert.equal(cache.get("ws", "b"), undefined);
  assert.ok(cache.get("ws", "a"));
  assert.ok(cache.get("ws", "c"));
  assert.equal(cache.bytesUsed, 8);
});

test("InMemoryDocumentCache skips entries larger than maxBytes and preserves text drafts", () => {
  const cache = new InMemoryDocumentCache(4);
  const big = new Uint8Array([1, 2, 3, 4, 5]).buffer;
  cache.set("ws", "big", big);
  assert.equal(cache.size, 0);
  assert.equal(cache.bytesUsed, 0);

  cache.setTextDraft("ws", "doc-1", { value: "edited", savedValue: "original" });
  assert.deepEqual(cache.getTextDraft("ws", "doc-1"), { value: "edited", savedValue: "original" });
  cache.delete("ws", "doc-1");
  assert.equal(cache.getTextDraft("ws", "doc-1"), undefined);
});

test("appendScrollback bounds retained PTY output to maxBytes", () => {
  const session = { scrollbackChunks: [] as string[], scrollbackBytes: 0 };
  appendScrollback(session, "aaaa", 10);
  appendScrollback(session, "bbbb", 10);
  appendScrollback(session, "cccc", 10);

  assert.equal(session.scrollbackChunks.join(""), "bbbbcccc");
  assert.equal(session.scrollbackBytes, 8);
});
