import assert from "node:assert/strict";
import { test } from "node:test";
import { blockingActionLabel, classifyFailure, EMPTY_STREAK_STATE, nextFailureStreak, recordFailure, shouldEscalate, type FailureKind } from "../src/core/assistant-failure.ts";

function kindOf(error: string): FailureKind {
  return classifyFailure({ origin: "generation", status: "error", error }).kind;
}

test("provider messages map to their kind", () => {
  assert.equal(kindOf("429 Too Many Requests"), "rate-limit");
  assert.equal(kindOf("401 Unauthorized"), "auth");
  assert.equal(kindOf("Invalid API key provided"), "auth");
  assert.equal(kindOf("read ECONNRESET"), "network");
  assert.equal(kindOf("TypeError: fetch failed"), "network");
  assert.equal(kindOf("getaddrinfo ENOTFOUND api.example.com"), "network");
  assert.equal(kindOf("404 model not found"), "model-unavailable");
  assert.equal(kindOf("529 Overloaded"), "model-unavailable");
  assert.equal(kindOf("503 Service Unavailable"), "model-unavailable");
  assert.equal(kindOf("This model's maximum context length is 8192 tokens"), "context-too-long");
  assert.equal(kindOf("prompt is too long: 250000 tokens"), "context-too-long");
  assert.equal(kindOf("something odd"), "unknown");
});

test("a context overflow is not mistaken for a rate limit", () => {
  assert.equal(kindOf("429: too many tokens in prompt, context length exceeded"), "context-too-long");
});

test("a bare number in a path or log line is not a status code", () => {
  assert.equal(kindOf("cannot open /var/log/401.log"), "unknown");
  assert.equal(kindOf("serving /srv/site/404/index.html"), "unknown");
  assert.equal(kindOf("wrote 503 bytes to out.txt"), "unknown");
});

test("a status code counts in HTTP context or at the start of a line", () => {
  assert.equal(kindOf("HTTP/1.1 401"), "auth");
  assert.equal(kindOf("API Error: status: 503"), "model-unavailable");
  assert.equal(kindOf("request failed\n429 slow down"), "rate-limit");
});

test("a socket file name and a tool timeout are not network errors", () => {
  assert.equal(kindOf("cannot connect to ./socket.sock"), "unknown");
  assert.equal(kindOf("the tool timed out after 30s"), "unknown");
});

test("quota and billing errors are a non-retryable billing failure, not a rate limit", () => {
  assert.equal(kindOf("You exceeded your current quota, please check your plan and billing details"), "billing");
  assert.equal(kindOf("insufficient_quota"), "billing");
  assert.equal(kindOf("Your credit balance is too low to access the API"), "billing");
  assert.equal(kindOf("429 insufficient_quota"), "billing");
  const failure = classifyFailure({ origin: "generation", status: "error", error: "insufficient_quota" });
  assert.equal(failure.title, "Credito o piano del provider esaurito");
  assert.equal(failure.hint, "Verifica il credito o il piano nell’account del provider, poi riprova.");
  assert.equal(failure.retryable, false);
  assert.equal(failure.tone, "error");
});

test("SDK transport messages are network errors", () => {
  assert.equal(kindOf("Connection error."), "network");
  assert.equal(kindOf("terminated"), "network");
  assert.equal(kindOf("TypeError: terminated"), "network");
  assert.equal(kindOf("socket hang up"), "network");
});

test("5xx responses are retryable model failures and 413 is a context overflow", () => {
  assert.equal(kindOf("500 Internal Server Error"), "model-unavailable");
  assert.equal(kindOf("502 Bad Gateway"), "model-unavailable");
  assert.equal(kindOf("HTTP/1.1 503"), "model-unavailable");
  assert.equal(kindOf("error: 529"), "model-unavailable");
  assert.equal(kindOf("The service is overloaded"), "model-unavailable");
  assert.equal(classifyFailure({ origin: "generation", status: "error", error: "502" }).retryable, true);
  assert.equal(kindOf("413 Request Entity Too Large"), "context-too-long");
  assert.equal(kindOf("request too large for this model"), "context-too-long");
  assert.equal(classifyFailure({ origin: "generation", status: "error", error: "413" }).retryable, false);
});

test("'not found' is a model failure only when it names the model", () => {
  assert.equal(kindOf("file not found: notes.txt"), "unknown");
  assert.equal(kindOf("model gpt-x not found"), "model-unavailable");
  assert.equal(kindOf("the model does not exist"), "model-unavailable");
});

test("interruption splits on who asked for it", () => {
  const stopped = classifyFailure({ origin: "generation", status: "interrupted", userStopped: true });
  assert.equal(stopped.kind, "user-stopped");
  const restarted = classifyFailure({ origin: "generation", status: "interrupted", error: "restart" });
  assert.equal(restarted.kind, "backend-interrupted");
  assert.equal(restarted.title, "Risposta interrotta: il backend si è riavviato");
  assert.equal(restarted.detail, "restart");
});

test("an error with no message and no text is an empty response", () => {
  assert.equal(classifyFailure({ origin: "generation", status: "error", emptyText: true }).kind, "empty-response");
  assert.equal(classifyFailure({ origin: "generation", status: "error" }).kind, "unknown");
});

test("rate limit is a warning and retryable; auth is not retryable", () => {
  const limit = classifyFailure({ origin: "generation", status: "error", error: "429" });
  assert.equal(limit.tone, "warning");
  assert.equal(limit.retryable, true);
  assert.equal(classifyFailure({ origin: "generation", status: "error", error: "401" }).retryable, false);
});

test("catalog, session and missing model are blocking", () => {
  for (const [origin, kind] of [["catalog", "catalog-unavailable"], ["session-init", "session-unavailable"], ["no-model", "no-model"]] as const) {
    const failure = classifyFailure({ origin, error: "boom" });
    assert.equal(failure.kind, kind);
    assert.equal(failure.blocking, true);
  }
  assert.equal(classifyFailure({ origin: "no-model" }).retryable, false);
  assert.equal(classifyFailure({ origin: "generation", status: "error", error: "x" }).blocking, false);
});

test("a rejected send keeps the backend message as the hint when it is not a known kind", () => {
  const failure = classifyFailure({ origin: "send-rejected", error: "Sessione assistente non valida.\naltro" });
  assert.equal(failure.kind, "request-rejected");
  assert.equal(failure.hint, "Sessione assistente non valida.");
  assert.equal(classifyFailure({ origin: "send-rejected", error: "fetch failed" }).kind, "network");
});

test("streak counts the same kind on the same model and escalates at two", () => {
  const first = nextFailureStreak(null, "network", "p:m");
  assert.equal(first.count, 1);
  const failure = classifyFailure({ origin: "generation", status: "error", error: "ECONNRESET" });
  assert.equal(shouldEscalate(failure, first), false);
  const second = nextFailureStreak(first, "network", "p:m");
  assert.equal(second.count, 2);
  assert.equal(shouldEscalate(failure, second), true);
  assert.equal(nextFailureStreak(second, "network", "p:other").count, 1);
  assert.equal(nextFailureStreak(second, "rate-limit", "p:m").count, 1);
});

test("a non-retryable failure never escalates", () => {
  const auth = classifyFailure({ origin: "generation", status: "error", error: "401" });
  assert.equal(shouldEscalate(auth, { kind: "auth", modelKey: "p:m", count: 5 }), false);
});

test("recordFailure counts once per run, not per snapshot or status change", () => {
  const input = { kind: "network" as const, modelKey: "p:m", restored: false };
  let state = recordFailure(EMPTY_STREAK_STATE, { ...input, runId: 1 });
  state = recordFailure(state, { ...input, runId: 1 });
  assert.equal(state.streak?.count, 1);
  state = recordFailure(state, { ...input, runId: 2 });
  assert.equal(state.streak?.count, 2);
});

test("recordFailure ignores a failure restored after reload and resets on stop", () => {
  const restored = recordFailure(EMPTY_STREAK_STATE, { kind: "network", modelKey: "p:m", runId: 0, restored: true });
  assert.equal(restored.streak, null);
  assert.equal(recordFailure(restored, { kind: "network", modelKey: "p:m", runId: 0, restored: false }).streak, null);
  const counted = recordFailure(EMPTY_STREAK_STATE, { kind: "network", modelKey: "p:m", runId: 1, restored: false });
  assert.equal(recordFailure(counted, { kind: "user-stopped", modelKey: "p:m", runId: 2, restored: false }).streak, null);
});

test("blockingActionLabel offers a recheck for no-model and a retry for retryable blockers", () => {
  assert.equal(blockingActionLabel(classifyFailure({ origin: "no-model" })), "Ricontrolla");
  assert.equal(blockingActionLabel(classifyFailure({ origin: "catalog", error: "x" })), "Riprova");
  assert.equal(blockingActionLabel(classifyFailure({ origin: "session-init" })), "Riprova");
  assert.equal(blockingActionLabel(classifyFailure({ origin: "generation", status: "error", error: "boom" })), null);
});
