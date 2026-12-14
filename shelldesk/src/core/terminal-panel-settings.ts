export type TerminalEscapeBehavior = "terminal" | "collapse";

export interface TerminalPanelSettings {
  escapeBehavior: TerminalEscapeBehavior;
}

export const DEFAULT_TERMINAL_PANEL_SETTINGS: TerminalPanelSettings = {
  escapeBehavior: "terminal",
};

/** Settings saved by older versions may still carry `autoHideSeconds`; it is ignored. */
export function parseTerminalPanelSettings(value: unknown): TerminalPanelSettings | null {
  if (typeof value !== "object" || value === null) return null;
  const settings = value as Record<string, unknown>;
  const escapeBehavior = Object.hasOwn(settings, "escapeBehavior")
    ? settings.escapeBehavior
    : DEFAULT_TERMINAL_PANEL_SETTINGS.escapeBehavior;
  if (escapeBehavior !== "terminal" && escapeBehavior !== "collapse") return null;
  return { escapeBehavior };
}
