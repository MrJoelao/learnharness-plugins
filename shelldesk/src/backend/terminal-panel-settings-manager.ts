import type { PluginBackendContext } from "learnharness-plugin-api";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_TERMINAL_PANEL_SETTINGS,
  parseTerminalPanelSettings,
} from "../core/terminal-panel-settings.ts";

const SETTINGS_FILE = "terminal-panel-settings.json";

export function registerTerminalPanelSettingsHandlers(ctx: PluginBackendContext): () => void {
  const handles = [
    ctx.handle("terminal-get-panel-settings", async () => {
      try {
        const saved: unknown = JSON.parse(await readFile(join(ctx.dataDirectory, SETTINGS_FILE), "utf8"));
        return parseTerminalPanelSettings(saved) ?? DEFAULT_TERMINAL_PANEL_SETTINGS;
      } catch {
        return DEFAULT_TERMINAL_PANEL_SETTINGS;
      }
    }),
    ctx.handle("terminal-save-panel-settings", async (raw) => {
      const settings = parseTerminalPanelSettings(raw);
      if (!settings) return { ok: false, error: "Impostazioni terminale non valide." };
      await mkdir(ctx.dataDirectory, { recursive: true });
      await writeFile(join(ctx.dataDirectory, SETTINGS_FILE), JSON.stringify(settings, null, 2), "utf8");
      return { ok: true };
    }),
  ];

  return () => handles.forEach((unregister) => unregister());
}
