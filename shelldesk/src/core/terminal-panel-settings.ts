export type TerminalEscapeBehavior = "terminal" | "collapse";

export interface TerminalPanelSettings {
  autoHideSeconds: number;
  escapeBehavior: TerminalEscapeBehavior;
}

export const DEFAULT_TERMINAL_PANEL_SETTINGS: TerminalPanelSettings = {
  autoHideSeconds: 0,
  escapeBehavior: "terminal",
};

export function parseTerminalPanelSettings(value: unknown): TerminalPanelSettings | null {
  if (typeof value !== "object" || value === null) return null;
  const settings = value as Record<string, unknown>;
  const autoHideSeconds = Object.hasOwn(settings, "autoHideSeconds")
    ? settings.autoHideSeconds
    : DEFAULT_TERMINAL_PANEL_SETTINGS.autoHideSeconds;
  const escapeBehavior = Object.hasOwn(settings, "escapeBehavior")
    ? settings.escapeBehavior
    : DEFAULT_TERMINAL_PANEL_SETTINGS.escapeBehavior;
  if (typeof autoHideSeconds !== "number" || !Number.isInteger(autoHideSeconds) || autoHideSeconds < 0 || autoHideSeconds > 600) return null;
  if (escapeBehavior !== "terminal" && escapeBehavior !== "collapse") return null;
  return { autoHideSeconds, escapeBehavior };
}
