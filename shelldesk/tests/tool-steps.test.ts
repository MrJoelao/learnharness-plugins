import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMAND_REJECTED_ANSWER, projectAgentSnapshot, type ProjectedToolCall } from "../src/core/agent-messages.ts";
import { extractExitCode, extractToolArtifacts, parsePageList, safeHttpUrl } from "../src/core/tool-artifacts.ts";
import { describeToolStep, failedToolsNote } from "../src/core/tool-steps.ts";

const SEARCH_OUTPUT = [
  "1. Nginx 502 Bad Gateway\n   URL: https://nginx.org/en/docs/\n   Common causes",
  "2. Fix 502\n   URL: https://example.com/fix?x=1\n   Steps",
  "3. Bad scheme\n   URL: javascript:alert(1)\n   nope",
  "4. Leaky\n   URL: https://example.com/cb?token=abc123\n   nope",
].join("\n\n");

function project(messages: unknown[], pending: { toolCallId: string; toolName: string; input: unknown }[] = []) {
  return projectAgentSnapshot({ id: "s", status: "idle", messages, pending }).messages[0]?.toolCalls ?? [];
}

function toolCall(id: string, name: string, args: Record<string, unknown>) {
  return { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] };
}

function toolResult(id: string, text: string, isError = false) {
  return { role: "toolResult", toolCallId: id, toolName: "x", isError, content: [{ type: "text", text }] };
}

test("safeHttpUrl keeps plain http(s) links and drops everything else", () => {
  assert.equal(safeHttpUrl("https://nginx.org/en/docs/"), "https://nginx.org/en/docs/");
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("file:///etc/passwd"), null);
  assert.equal(safeHttpUrl("https://user:pw@example.com/"), null);
  assert.equal(safeHttpUrl("https://example.com/?token=abc123"), null);
  assert.equal(safeHttpUrl("not a url"), null);
});

test("web_search artifacts are the cited results, without unsafe links", () => {
  assert.deepEqual(extractToolArtifacts("web_search", {}, SEARCH_OUTPUT), [
    { kind: "link", title: "Nginx 502 Bad Gateway", url: "https://nginx.org/en/docs/" },
    { kind: "link", title: "Fix 502", url: "https://example.com/fix?x=1" },
  ]);
});

test("web_fetch links the fetched page; read_pdf reports the pages it read", () => {
  assert.deepEqual(extractToolArtifacts("web_fetch", { url: "https://example.com/doc" }, "text"), [
    { kind: "link", title: "example.com", url: "https://example.com/doc" },
  ]);
  assert.deepEqual(extractToolArtifacts("read_pdf", { question: "q" }, "[PDF pages read: 2, 3]\n\nbrief"), [{ kind: "pages", pages: "2, 3", numbers: [2, 3], more: 0, tabId: null }]);
  assert.deepEqual(extractToolArtifacts("read_pdf", { pages: "1-3" }, "raw text"), [{ kind: "pages", pages: "1-3", numbers: [1, 2, 3], more: 0, tabId: null }]);
  assert.deepEqual(extractToolArtifacts("exec_command", { command: "ls" }, "out"), []);
});

test("extractExitCode reads the exec_command result only", () => {
  assert.equal(extractExitCode("exec_command", "Target: web\n\nExit code: 127\n\nSTDERR:\nnope"), 127);
  assert.equal(extractExitCode("exec_command", "no code here"), undefined);
  assert.equal(extractExitCode("web_search", "Exit code: 1"), undefined);
});

test("projection attaches artifacts and exit code only to successful calls", () => {
  const calls = project([
    toolCall("a", "web_search", { query: "nginx" }),
    toolResult("a", SEARCH_OUTPUT),
    toolCall("b", "exec_command", { command: "false" }),
    toolResult("b", "Target: web\n\nExit code: 1"),
    toolCall("c", "web_fetch", { url: "https://example.com/doc" }),
    toolResult("c", "boom", true),
  ]);
  assert.equal(calls[0]?.artifacts?.length, 2);
  assert.equal(calls[1]?.exitCode, 1);
  assert.equal(calls[2]?.artifacts, undefined);
});

test("long output is flagged as truncated", () => {
  const [call] = project([toolCall("a", "exec_command", { command: "cat big" }), toolResult("a", "x".repeat(5000))]);
  assert.equal(call?.outcome.status === "ok" && call.outcome.truncated, true);
});

function describe(call: ProjectedToolCall, awaiting: string[] = []) {
  return describeToolStep(call, new Set(awaiting));
}

test("a running call reads as running, an unconfirmed command as waiting", () => {
  const running: ProjectedToolCall = { id: "a", name: "exec_command", args: "ls", outcome: { status: "running" } };
  assert.equal(describe(running).state, "running");
  assert.equal(describe(running).label, "Eseguo il comando");
  assert.equal(describe(running, ["a"]).state, "waiting");
  assert.equal(describe(running, ["a"]).label, "Comando in attesa di conferma");
});

test("a declined command is not shown as executed", () => {
  const view = describe({ id: "a", name: "exec_command", args: "rm -rf x", outcome: { status: "ok", output: COMMAND_REJECTED_ANSWER } });
  assert.equal(view.state, "declined");
  assert.equal(view.label, "Comando rifiutato");
  assert.equal(view.output, null);
});

test("a failed exit code stays visible on the finished row", () => {
  const view = describe({ id: "a", name: "exec_command", args: "false", outcome: { status: "ok", output: "Exit code: 1" }, exitCode: 1 });
  assert.equal(view.state, "ok");
  assert.deepEqual(view.badge, { text: "exit 1", tone: "error" });
});

test("search results replace the raw output with links", () => {
  const view = describe({
    id: "a",
    name: "web_search",
    args: "nginx",
    outcome: { status: "ok", output: "1. raw" },
    artifacts: [{ kind: "link", title: "Nginx", url: "https://nginx.org/en/docs/" }],
  });
  assert.equal(view.output, null);
  assert.deepEqual(view.links, [{ title: "Nginx", url: "https://nginx.org/en/docs/", host: "nginx.org" }]);
  assert.deepEqual(view.badge, { text: "1 risultato", tone: "neutral" });
});

test("errors keep their message; unknown tools fall back to their name", () => {
  const failed = describe({ id: "a", name: "web_fetch", args: "https://x.test", outcome: { status: "error", output: "timeout", truncated: true } });
  assert.equal(failed.state, "error");
  assert.deepEqual(failed.output, { title: "Errore", text: "timeout", truncated: true });
  const unknown = describe({ id: "b", name: "mystery", args: "", outcome: { status: "running" } });
  assert.equal(unknown.label, "Uso mystery");
  assert.equal(unknown.input, null);
});

test("a proposed lab check links to its card instead of dumping the tool result", () => {
  const view = describe({ id: "a", name: "propose_lab_check", args: "Script eseguibile", outcome: { status: "ok", output: "Check proposed" } });
  assert.equal(view.hasLabCheckCard, true);
  assert.equal(view.output, null);
});

test("failedToolsNote lists each failed tool once and ignores the others", () => {
  const call = (id: string, name: string, status: "ok" | "error" | "running"): ProjectedToolCall => ({
    id, name, args: "",
    outcome: status === "running" ? { status } : { status, output: "x" },
  });
  assert.equal(failedToolsNote([call("1", "web_search", "ok"), call("2", "read_pdf", "running")]), null);
  assert.equal(
    failedToolsNote([call("1", "web_search", "error"), call("2", "web_search", "error"), call("3", "web_fetch", "error")]),
    "Ha proseguito senza: ricerca web non riuscita, pagina non letta",
  );
});

test("read_pdf pages carry the tab they were read from and structured numbers", () => {
  const [artifact] = extractToolArtifacts("read_pdf", {}, "[PDF pages read: 2, 4-6] [PDF tab: tab-7]\n\nbrief");
  assert.deepEqual(artifact, { kind: "pages", pages: "2, 4-6", numbers: [2, 4, 5, 6], more: 0, tabId: "tab-7" });
  const view = describe({
    id: "a", name: "read_pdf", args: "q", outcome: { status: "ok", output: "brief" },
    artifacts: [artifact!],
  });
  assert.deepEqual(view.pageNumbers, [2, 4, 5, 6]);
  assert.equal(view.pdfTabId, "tab-7");
  assert.deepEqual(parsePageList("3, 3, x, 0, 9-8"), { numbers: [3], more: 0 });
  assert.deepEqual(describe({ id: "b", name: "web_fetch", args: "u", outcome: { status: "ok", output: "t" } }).pageNumbers, []);
});

test("a page list past the cap or the clipped display keeps every page counted", () => {
  const pages = Array.from({ length: 50 }, (_, i) => i + 1).join(", ");
  const [artifact] = extractToolArtifacts("read_pdf", {}, `[PDF pages read: ${pages}] [PDF tab: t]\n\nx`);
  assert.equal(artifact?.kind === "pages" && artifact.numbers.length, 30);
  assert.equal(artifact?.kind === "pages" && artifact.more, 20);
  assert.equal(artifact?.kind === "pages" && artifact.numbers.at(-1), 30);
  assert.deepEqual(parsePageList("1-100000").more, 5000 - 30);
});
