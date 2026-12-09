import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerConnectionManagerHandlers } from "./backend/connection-manager.ts";
import { registerTerminalManagerHandlers } from "./backend/terminal-manager.ts";
import { registerAssistantHandlers } from "./backend/assistant-manager.ts";
import { registerTerminalPanelSettingsHandlers } from "./backend/terminal-panel-settings-manager.ts";
import { registerPdfWorkspaceSettingsHandlers } from "./backend/pdf-workspace-settings-manager.ts";
import { registerPdfCacheHandlers } from "./backend/pdf-cache-manager.ts";

export function activate(ctx: PluginBackendContext): () => void {
  const unregisterMode = ctx.registerMode({
    id: "shelldesk-mode",
    name: "ShellDesk",
    description: "Laboratorio interattivo per ambienti Docker e SSH con terminale reale.",
    category: "Simulation",
    icon: "Code",
    tags: ["docker", "ssh", "shell", "terminal"],
    difficulty: "intermediate",
    capabilities: ["simulation", "step-by-step"],
    showWorkspaceHeader: false,
    initializeWorkspace({ storage }) {
      return storage.set("shelldesk-workspace-state", {
        version: 1,
        assistantWidth: 360,
        assistantOpen: true,
        assistant: { includePdf: true, includeTerminal: false, permissionMode: "read_only", pedagogicalMode: "socratic" },
        pdf: { tabs: [], activeName: null },
      });
    }
  });

  const unregisterCm = registerConnectionManagerHandlers(ctx);
  const unregisterTm = registerTerminalManagerHandlers(ctx);
  const unregisterAi = registerAssistantHandlers(ctx);
  const unregisterTerminalSettings = registerTerminalPanelSettingsHandlers(ctx);
  const unregisterPdfSettings = registerPdfWorkspaceSettingsHandlers(ctx);
  const unregisterPdfCache = registerPdfCacheHandlers(ctx);

  return () => {
    unregisterMode();
    unregisterCm();
    unregisterTm();
    unregisterAi();
    unregisterTerminalSettings();
    unregisterPdfSettings();
    unregisterPdfCache();
  };
}
