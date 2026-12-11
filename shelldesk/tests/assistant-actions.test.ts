import { test } from "node:test";
import assert from "node:assert/strict";
import { splitMessageSegments, validateInsertableCommand } from "../src/core/assistant-actions.ts";

const done = { complete: true };

test("splits prose and labelled shell fences in order", () => {
  const text = [
    "Torna alla cartella:",
    "",
    "```bash",
    "cd /home/lab2",
    "```",
    "",
    "Poi controlla:",
    "",
    "```sh",
    "pwd",
    "```",
    "",
    "Dovresti vedere `/home/lab2`.",
  ].join("\n");

  assert.deepEqual(splitMessageSegments(text, done), [
    { kind: "markdown", text: "Torna alla cartella:" },
    { kind: "command", command: "cd /home/lab2", language: "bash", fence: "```bash\ncd /home/lab2\n```" },
    { kind: "markdown", text: "Poi controlla:" },
    { kind: "command", command: "pwd", language: "sh", fence: "```sh\npwd\n```" },
    { kind: "markdown", text: "Dovresti vedere `/home/lab2`." },
  ]);
});

test("keeps unlabelled, non-shell and empty fences in the prose", () => {
  const text = "```\nls\n```\n```json\n{\"a\":1}\n```\n```bash\n   \n```";
  assert.deepEqual(splitMessageSegments(text, done), [{ kind: "markdown", text }]);
});

test("keeps indented fences inside list items in the prose", () => {
  const text = "1. Primo passo:\n   ```bash\n   make qemu\n   ```\n2. Secondo passo";
  assert.deepEqual(splitMessageSegments(text, done), [{ kind: "markdown", text }]);
});

test("does not split shell fences nested inside another fence", () => {
  const text = "````markdown\n```bash\nls\n```\n````";
  assert.deepEqual(splitMessageSegments(text, done), [{ kind: "markdown", text }]);
});

test("accepts tilde fences, longer closers, CRLF and multi-line commands", () => {
  assert.deepEqual(splitMessageSegments("~~~zsh\r\necho uno\r\necho due\r\n~~~~\r\n", done), [
    { kind: "command", command: "echo uno\necho due", language: "zsh", fence: "~~~zsh\necho uno\necho due\n~~~~" },
  ]);
  assert.deepEqual(splitMessageSegments("```Bash title=x\nls\n```", done), [
    { kind: "command", command: "ls", language: "bash", fence: "```Bash title=x\nls\n```" },
  ]);
});

test("an unclosed fence stays in the prose while streaming", () => {
  assert.deepEqual(splitMessageSegments("Prova:\n```bash\nmake gr", { complete: false }), [
    { kind: "markdown", text: "Prova:\n```bash\nmake gr" },
  ]);
});

test("a closing fence on the unterminated last line waits for completion", () => {
  const text = "Prova:\n```bash\nmake grade\n```";
  assert.equal(splitMessageSegments(text, { complete: false }).length, 1);
  assert.equal(splitMessageSegments(`${text}\n`, { complete: false }).length, 2);
  assert.equal(splitMessageSegments(text, done).length, 2);
});

test("returns nothing for blank text", () => {
  assert.deepEqual(splitMessageSegments("  \n\n", done), []);
});

test("allows one-line insertion and rejects submission/control characters", () => {
  assert.deepEqual(validateInsertableCommand("git status"), { ok: true });
  assert.equal(validateInsertableCommand("echo one\necho two").ok, false);
  assert.equal(validateInsertableCommand("echo safe\rwhoami").ok, false);
  assert.equal(validateInsertableCommand("  \t  ").ok, false);
  assert.equal(validateInsertableCommand("x".repeat(2_001)).ok, false);
});
