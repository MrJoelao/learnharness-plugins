/**
 * Stable identity of the terminal a question was asked for. Unlike the PTY
 * session id it survives reconnects and reloads, so a suggested command can be
 * checked against the terminal it was written for.
 */
export interface TerminalTarget {
  /** Connection type, profile and container: what the shell actually runs on. */
  key: string;
  /** Human-readable name, e.g. "Docker · lab › 3f2a9c1b0d4e". */
  label: string;
}

const KEY = /^[A-Za-z0-9:._-]{1,200}$/;
const MARKER = /\n\n<terminal_target id="([^"]*)"\/>\s*$/;

export function terminalTargetKey(target: { type: string; profileId: string; containerId?: string | undefined }): string {
  return [target.type, target.profileId, target.containerId].filter(Boolean).join(":");
}

/** Appended last to a user message, so the agent history remembers the target. */
export function formatTerminalTargetMarker(key: string): string {
  return KEY.test(key) ? `<terminal_target id="${key}"/>` : "";
}

export function parseTerminalTargetMarker(userMessage: string): string | undefined {
  const key = MARKER.exec(userMessage)?.[1];
  return key && KEY.test(key) ? key : undefined;
}
