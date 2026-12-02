import { test } from "node:test";
import assert from "node:assert/strict";
import { extractShellCommandSuggestions, validateInsertableCommand } from "../src/core/assistant-actions.ts";

test("extracts only explicitly labelled shell code blocks", () => {
  const suggestions = extractShellCommandSuggestions([
    "Run this:",
    "```bash",
    "printf 'hello'",
    "```",
    "```json",
    '{"command":"ignored"}',
    "```",
    "```sh\nls -la\n```",
  ].join("\n"));

  assert.deepEqual(suggestions, [
    { language: "bash", command: "printf 'hello'" },
    { language: "sh", command: "ls -la" },
  ]);
});

test("extracts at most five bounded command suggestions", () => {
  const markdown = Array.from({ length: 8 }, (_, i) => `\`\`\`zsh\necho ${i}\n\`\`\``).join("\n");
  assert.equal(extractShellCommandSuggestions(markdown).length, 5);
  assert.equal(extractShellCommandSuggestions(`\`\`\`bash\n${"x".repeat(2_001)}\n\`\`\``).length, 0);
});

test("allows one-line insertion and rejects submission/control characters", () => {
  assert.deepEqual(validateInsertableCommand("git status"), { ok: true });
  assert.equal(validateInsertableCommand("echo one\necho two").ok, false);
  assert.equal(validateInsertableCommand("echo safe\rwhoami").ok, false);
  assert.equal(validateInsertableCommand("  \t  ").ok, false);
  assert.equal(validateInsertableCommand("x".repeat(2_001)).ok, false);
});
