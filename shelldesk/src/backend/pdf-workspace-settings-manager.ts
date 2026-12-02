import type { PluginBackendContext } from "learnharness-plugin-api";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_PDF_WORKSPACE_SETTINGS,
  parsePdfWorkspaceSettings,
} from "../core/pdf-workspace-settings.ts";

const SETTINGS_FILE = "pdf-workspace-settings.json";

export function registerPdfWorkspaceSettingsHandlers(ctx: PluginBackendContext): () => void {
  const handles = [
    ctx.handle("pdf-get-workspace-settings", async () => {
      try {
        const saved: unknown = JSON.parse(await readFile(join(ctx.dataDirectory, SETTINGS_FILE), "utf8"));
        return parsePdfWorkspaceSettings(saved) ?? DEFAULT_PDF_WORKSPACE_SETTINGS;
      } catch {
        return DEFAULT_PDF_WORKSPACE_SETTINGS;
      }
    }),
    ctx.handle("pdf-save-workspace-settings", async (raw) => {
      const settings = parsePdfWorkspaceSettings(raw);
      if (!settings) return { ok: false, error: "Impostazioni PDF non valide." };
      await mkdir(ctx.dataDirectory, { recursive: true });
      await writeFile(join(ctx.dataDirectory, SETTINGS_FILE), JSON.stringify(settings, null, 2), "utf8");
      return { ok: true };
    }),
  ];

  return () => handles.forEach((unregister) => unregister());
}
