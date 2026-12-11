/** Read-only extraction and validation for user-controlled AI command handoff. */

export type MessageSegment =
  | { kind: "markdown"; text: string }
  | { kind: "command"; command: string; language: string; fence: string };

const SHELL_LANGUAGES = new Set(["bash", "sh", "shell", "zsh", "fish"]);
const OPENER = /^(\s*)(`{3,}|~{3,})(.*)$/;
const MAX_COMMAND_LENGTH = 2_000;

/**
 * Splits a reply into prose and shell-command segments so each command can carry
 * its own actions. Only closed, explicitly labelled shell fences at column 0
 * become commands. Indented fences belong to list items and stay in the prose,
 * because separating them would break the list. While a reply is still
 * streaming (`complete: false`) a closing fence on the last, unterminated line
 * does not count yet: it might still grow into something else.
 */
export function splitMessageSegments(markdown: string, options: { complete: boolean }): MessageSegment[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const segments: MessageSegment[] = [];
  let prose: string[] = [];

  const flushProse = () => {
    const text = prose.join("\n").replace(/^\s*\n/, "").replace(/\n\s*$/, "");
    if (text.trim()) segments.push({ kind: "markdown", text });
    prose = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const opener = OPENER.exec(lines[i]!);
    const marker = opener?.[2];
    const info = opener?.[3] ?? "";
    if (!opener || !marker || (marker[0] === "`" && info.includes("`"))) {
      prose.push(lines[i]!);
      continue;
    }
    const close = findClosingFence(lines, i + 1, marker, options.complete);
    if (close === -1) {
      prose.push(...lines.slice(i));
      break;
    }
    const block = lines.slice(i, close + 1);
    const language = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const command = block.slice(1, -1).join("\n").replace(/\n+$/, "");
    if (opener[1] === "" && SHELL_LANGUAGES.has(language) && command.trim()) {
      flushProse();
      segments.push({ kind: "command", command, language, fence: block.join("\n") });
    } else {
      prose.push(...block);
    }
    i = close;
  }
  flushProse();
  return segments;
}

function findClosingFence(lines: readonly string[], from: number, marker: string, complete: boolean): number {
  const closer = new RegExp(`^\\s*${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
  for (let j = from; j < lines.length; j++) {
    if (!closer.test(lines[j]!)) continue;
    const isUnterminatedTail = j === lines.length - 1 && !complete;
    return isUnterminatedTail ? -1 : j;
  }
  return -1;
}

/** A handoff is insertable only if it cannot implicitly submit shell input. */
export function validateInsertableCommand(command: string): { ok: true } | { ok: false; reason: string } {
  if (!command.trim()) return { ok: false, reason: "Il comando è vuoto." };
  if (command.length > MAX_COMMAND_LENGTH) return { ok: false, reason: "Il comando è troppo lungo per l’inserimento diretto." };
  if (/[\r\n\u0000-\u001f\u007f]/.test(command)) {
    return { ok: false, reason: "L’inserimento diretto è limitato a una riga per evitare l’invio accidentale." };
  }
  return { ok: true };
}
