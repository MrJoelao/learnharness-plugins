import type { PanelState } from "../types/terminal.ts";

export const TERMINAL_ESCAPE_COOLDOWN_MS = 360;

export function nextEscapePanelState(state: PanelState): PanelState | null {
  switch (state) {
    case "fullscreen":
      return "expanded";
    case "expanded":
      return "pill";
    case "pill":
      return "minimized";
    case "minimized":
      return null;
  }
}

export function canHandleEscape(now: number, lastEscapeAt: number, cooldownMs = TERMINAL_ESCAPE_COOLDOWN_MS): boolean {
  return now - lastEscapeAt >= cooldownMs;
}
