/** Read-only extraction and validation for user-controlled AI command handoff. */

export interface ShellCommandSuggestion {
  command: string;
  language: string;
}

const SHELL_FENCE = /```(bash|sh|shell|zsh|fish)\s*\r?\n([\s\S]*?)```/gi;
const MAX_COMMAND_LENGTH = 2_000;

/** Only explicitly labelled shell code blocks become transferable commands. */
export function extractShellCommandSuggestions(markdown: string): ShellCommandSuggestion[] {
  const suggestions: ShellCommandSuggestion[] = [];
  for (const match of markdown.matchAll(SHELL_FENCE)) {
    const language = match[1]?.toLowerCase();
    const command = match[2]?.replace(/\r\n/g, "\n").replace(/\n+$/, "");
    if (!language || !command?.trim() || command.length > MAX_COMMAND_LENGTH || suggestions.length >= 5) continue;
    suggestions.push({ command, language });
  }
  return suggestions;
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
