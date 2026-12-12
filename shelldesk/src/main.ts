import type { PluginFrontendContext, PluginSettingsSchema, PluginWidgetHandle, PluginWorkspaceRendererContext } from "learnharness-plugin-api";
import type { ActiveConnection } from "./types/connection.ts";
import type { ContainerInfo } from "./types/connection.ts";
import { mountConnectionManagerScreen } from "./ui/connection-manager/index.ts";
import { mountConnectionStatusBar } from "./ui/connection-manager/status-bar.ts";
import { mountTerminalPanel } from "./ui/terminal-panel/index.ts";
import type { TerminalPanelHandle } from "./ui/terminal-panel/index.ts";
import type { ListSessionsResult, SessionId, TerminalSession } from "./types/terminal.ts";
import { pickSessions } from "./core/terminal-reattach.ts";
import { createSingleFlight } from "./core/single-flight.ts";
import { mountPdfWorkspace } from "./ui/pdf-workspace/index.ts";
import type { PdfTabId, PdfWorkspaceHandle, PdfWorkspaceSavedState } from "./types/pdf.ts";
import { mountAssistant } from "./ui/assistant/index.ts";
import { confirmAction } from "./ui/confirm-action.ts";
import type { AssistantPreferences } from "./ui/assistant/index.ts";
import {
  ASSISTANT_PEDAGOGICAL_MODES,
  DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
  isAssistantPermissionMode,
  isAssistantThinkingLevel,
  normalizeAssistantPedagogicalMode,
  parseAssistantContextSettings,
  resolveProactiveHints,
} from "./core/assistant-settings.ts";
import type { AssistantContextSettings } from "./core/assistant-settings.ts";
import { DEFAULT_TERMINAL_PANEL_SETTINGS, parseTerminalPanelSettings } from "./core/terminal-panel-settings.ts";
import { MAX_DOCUMENT_TABS } from "./core/local-documents.ts";
import type { TerminalPanelSettings } from "./core/terminal-panel-settings.ts";
import { DEFAULT_PDF_WORKSPACE_SETTINGS, parsePdfWorkspaceSettings } from "./core/pdf-workspace-settings.ts";
import type { PdfWorkspaceSettings } from "./core/pdf-workspace-settings.ts";

interface ShellDeskWorkspaceState {
  version: 1;
  assistantWidth: number;
  assistantOpen: boolean;
  assistant: AssistantPreferences;
  pdf: PdfWorkspaceSavedState;
}

export function activate(ctx: PluginFrontendContext): () => void {
  let assistantContextSettings: AssistantContextSettings = DEFAULT_ASSISTANT_CONTEXT_SETTINGS;
  let terminalPanelSettings: TerminalPanelSettings = DEFAULT_TERMINAL_PANEL_SETTINGS;
  let pdfWorkspaceSettings: PdfWorkspaceSettings = DEFAULT_PDF_WORKSPACE_SETTINGS;
  const settingsListeners = new Set<(settings: AssistantContextSettings) => void>();
  const terminalSettingsListeners = new Set<(settings: TerminalPanelSettings) => void>();
  const pdfSettingsListeners = new Set<(settings: PdfWorkspaceSettings) => void>();
  const settingsHandles = new Set<PluginWidgetHandle<PluginSettingsSchema>>();
  const promptEditors = new Set<HTMLTextAreaElement>();
  let unregisterSettings: (() => void) | null = null;

  const updateSettingsUi = () => {
    const rows = createSettingsRows(assistantContextSettings, terminalPanelSettings, pdfWorkspaceSettings, saveAssistantSettings, saveTerminalPanelSettings, savePdfWorkspaceSettings);
    for (const handle of settingsHandles) handle.update({ rows });
    for (const editor of promptEditors) {
      if (document.activeElement !== editor) editor.value = assistantContextSettings.systemPrompt;
      const count = editor.parentElement?.querySelector<HTMLElement>(".slp-settings-prompt-count");
      if (count) count.textContent = `${editor.value.length} / 5.000`;
    }
  };
  const publishAssistantSettings = (settings: AssistantContextSettings) => {
    assistantContextSettings = settings;
    updateSettingsUi();
    for (const listener of settingsListeners) listener(settings);
  };
  const publishTerminalPanelSettings = (settings: TerminalPanelSettings) => {
    terminalPanelSettings = settings;
    updateSettingsUi();
    for (const listener of terminalSettingsListeners) listener(settings);
  };
  const saveAssistantSettings = async (settings: AssistantContextSettings) => {
    const previous = assistantContextSettings;
    publishAssistantSettings(settings);
    try {
      const result = await ctx.call<{ ok: boolean; error?: string }>("assistant-save-context-settings", settings);
      if (!result.ok) throw new Error(result.error ?? "Impossibile salvare le impostazioni dell'assistente.");
    } catch (error) {
      publishAssistantSettings(previous);
      throw error;
    }
  };
  const saveTerminalPanelSettings = async (settings: TerminalPanelSettings) => {
    const previous = terminalPanelSettings;
    publishTerminalPanelSettings(settings);
    try {
      const result = await ctx.call<{ ok: boolean; error?: string }>("terminal-save-panel-settings", settings);
      if (!result.ok) throw new Error(result.error ?? "Impossibile salvare le impostazioni del terminale.");
    } catch (error) {
      publishTerminalPanelSettings(previous);
      throw error;
    }
  };
  const publishPdfWorkspaceSettings = (settings: PdfWorkspaceSettings) => {
    pdfWorkspaceSettings = settings;
    updateSettingsUi();
    for (const listener of pdfSettingsListeners) listener(settings);
  };
  const savePdfWorkspaceSettings = async (settings: PdfWorkspaceSettings) => {
    const previous = pdfWorkspaceSettings;
    publishPdfWorkspaceSettings(settings);
    try {
      const result = await ctx.call<{ ok: boolean; error?: string }>("pdf-save-workspace-settings", settings);
      if (!result.ok) throw new Error(result.error ?? "Impossibile salvare le impostazioni PDF.");
    } catch (error) {
      publishPdfWorkspaceSettings(previous);
      throw error;
    }
  };

  unregisterSettings = ctx.registerSettings((container, signal) => {
    const root = document.createElement("div");
    root.className = "lh-root shelldesk-settings-root";
    const promptSection = document.createElement("section");
    promptSection.className = "slp-settings-prompt";
    const label = document.createElement("label");
    label.className = "slp-settings-label";
    label.htmlFor = "shelldesk-system-prompt";
    label.textContent = "Prompt di sistema";
    const description = document.createElement("p");
    description.className = "slp-settings-description";
    description.id = "shelldesk-system-prompt-description";
    description.textContent = "Istruzioni inviate all’assistente. Modificandole sostituisci il prompt predefinito.";
    const editor = document.createElement("textarea");
    editor.className = "slp-settings-prompt-editor";
    editor.id = label.htmlFor;
    editor.setAttribute("aria-describedby", description.id);
    editor.maxLength = 5_000;
    editor.rows = 10;
    editor.value = assistantContextSettings.systemPrompt;
    const count = document.createElement("span");
    count.className = "slp-settings-prompt-count";
    count.textContent = `${editor.value.length} / 5.000`;
    const saveStatus = document.createElement("span");
    saveStatus.className = "slp-settings-prompt-status";
    saveStatus.setAttribute("role", "status");
    const rowsContainer = document.createElement("div");
    rowsContainer.className = "slp-settings-rows";
    promptSection.append(label, description, editor, count, saveStatus);
    const profileSection = document.createElement("section");
    profileSection.className = "slp-settings-profile";
    const profileLabel = document.createElement("h3");
    profileLabel.className = "slp-settings-label";
    profileLabel.textContent = "Profilo di studio";
    const profileDescription = document.createElement("p");
    profileDescription.className = "slp-settings-description";
    profileDescription.textContent = "Storico delle verifiche pratiche di ogni workspace (superate o no, con i tentativi). L’assistente lo usa per adattare le spiegazioni e puoi vederlo nel Contesto. Azzerarlo non cancella le chat.";
    const resetHost = document.createElement("div");
    resetHost.className = "lh-no-drag";
    const resetStatus = document.createElement("span");
    resetStatus.className = "slp-settings-prompt-status";
    resetStatus.setAttribute("role", "status");
    profileSection.append(profileLabel, profileDescription, resetHost, resetStatus);
    root.append(promptSection, rowsContainer, profileSection);
    container.append(root);
    promptEditors.add(editor);
    const widget = ctx.ui.mountSettingsRows(rowsContainer, {
      rows: createSettingsRows(assistantContextSettings, terminalPanelSettings, pdfWorkspaceSettings, saveAssistantSettings, saveTerminalPanelSettings, savePdfWorkspaceSettings),
    }, { signal });
    settingsHandles.add(widget);
    const resetButton = ctx.ui.mountButton(resetHost, {
      label: "Azzera profilo di studio",
      variant: "destructive",
      onClick: async () => {
        resetStatus.textContent = "";
        const confirmed = await confirmAction(ctx, signal, "Azzerare il profilo di studio?", "Lo storico delle verifiche pratiche di tutti i workspace verrà cancellato. Le chat restano. L’operazione non si può annullare.", "Azzera", true);
        if (!confirmed || signal.aborted) return;
        try {
          const result = await ctx.call<{ ok: true } | { ok: false; error: string }>("profile-reset-all");
          resetStatus.textContent = result.ok ? "Profilo azzerato" : result.error;
        } catch (error) {
          resetStatus.textContent = error instanceof Error ? error.message : String(error);
        }
      },
    }, { signal });
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const savePrompt = async () => {
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = null;
      saveStatus.textContent = "Salvataggio…";
      try {
        await saveAssistantSettings({ ...assistantContextSettings, systemPrompt: editor.value });
        saveStatus.textContent = "Salvato";
      } catch {
        saveStatus.textContent = "Salvataggio non riuscito";
      }
    };
    editor.addEventListener("input", () => {
      saveStatus.textContent = "";
      count.textContent = `${editor.value.length} / 5.000`;
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { void savePrompt(); }, 400);
    }, { signal });
    editor.addEventListener("blur", () => { void savePrompt(); }, { signal });
    const cleanup = () => {
      if (saveTimer !== null) clearTimeout(saveTimer);
      promptEditors.delete(editor);
      settingsHandles.delete(widget);
      widget.dispose();
      resetButton.dispose();
      root.remove();
    };
    signal.addEventListener("abort", cleanup, { once: true });
    return () => {
      signal.removeEventListener("abort", cleanup);
      cleanup();
    };
  });
  const assistantSettingsReady = ctx.call<unknown>("assistant-get-context-settings").then((value) => {
    const settings = parseAssistantContextSettings(value);
    if (settings) publishAssistantSettings(settings);
  }).catch(() => undefined);
  const terminalSettingsReady = ctx.call<unknown>("terminal-get-panel-settings").then((value) => {
    const settings = parseTerminalPanelSettings(value);
    if (settings) publishTerminalPanelSettings(settings);
  }).catch(() => undefined);
  const pdfSettingsReady = ctx.call<unknown>("pdf-get-workspace-settings").then((value) => {
    const settings = parsePdfWorkspaceSettings(value);
    if (settings) publishPdfWorkspaceSettings(settings);
  }).catch(() => undefined);

  const unregisterMode = ctx.registerModeRenderer("shelldesk", "shelldesk-mode", {
    mount(container: HTMLElement, context: PluginWorkspaceRendererContext) {
      const root = document.createElement("div");
      root.className = "lh-root shelldesk-root";
      container.appendChild(root);

      // ----------------------------------------------------------------
      // Active connection + terminal panel state
      // ----------------------------------------------------------------
      let activeConn: ActiveConnection | null = null;
      let activeContainerId: string | undefined;
      let terminalPanel: TerminalPanelHandle | null = null;
      let pdfWorkspace: PdfWorkspaceHandle | null = null;
      let pdfWorkspaceAc: AbortController | null = null;
      let pdfAbortForwarder: (() => void) | null = null;
      let assistantHandle: ReturnType<typeof mountAssistant> | null = null;
      let assistantWidth = 400;
      let assistantOpen = true;
      let assistantContainerRef: HTMLElement | null = null;
      let assistantSplitterRef: HTMLElement | null = null;
      let assistantToggleButton: HTMLButtonElement | null = null;
      let assistantHintLabel: string | null = null;
      const contextListeners = new Set<() => void>();
      let unsubscribeEpisodes: (() => void) | null = null;
      const notifyContextListeners = () => { for (const listener of [...contextListeners]) listener(); };
      let assistantPreferences: AssistantPreferences = { ...DEFAULT_ASSISTANT_CONTEXT_SETTINGS, pedagogicalMode: undefined };
      let lastPdfState: PdfWorkspaceSavedState = { tabs: [], activeName: null };
      let pdfUnsubscribe: (() => void) | null = null;
      let pdfContainerRef: HTMLElement | null = null;
      let terminalButton: HTMLButtonElement | null = null;
      let workspaceErrorDismiss: { dispose: () => void } | null = null;
      let workspaceErrorText = "";
      let persistTimer: ReturnType<typeof setTimeout> | null = null;
      let savedWorkspaceState: ShellDeskWorkspaceState | undefined;
      let workspaceStateReady = false;
      const settingsListener = (settings: AssistantContextSettings) => {
        assistantPreferences = { ...assistantPreferences, ...settings, pedagogicalMode: assistantPreferences.pedagogicalMode };
        assistantHandle?.setContextSettings(settings);
        persistWorkspaceState();
      };
      const terminalSettingsListener = (settings: TerminalPanelSettings) => terminalPanel?.updateSettings(settings);
      const pdfSettingsListener = (settings: PdfWorkspaceSettings) => {
        void pdfWorkspace?.setPersistenceEnabled(settings.rememberOpenPdfs).then(persistWorkspaceState).catch(() => undefined);
      };
      settingsListeners.add(settingsListener);
      terminalSettingsListeners.add(terminalSettingsListener);
      pdfSettingsListeners.add(pdfSettingsListener);
      let connectionAttempt = new AbortController();
      const savedWorkspaceReady = context.storage.get<unknown>("shelldesk-workspace-state")
        .then((value) => { savedWorkspaceState = parseWorkspaceState(value); workspaceStateReady = true; })
        .catch(() => { workspaceStateReady = true; });

      function readWorkspaceState(): ShellDeskWorkspaceState {
        return {
          version: 1,
          assistantWidth,
          assistantOpen,
          assistant: assistantHandle?.getPreferences?.() ?? assistantPreferences,
          pdf: pdfWorkspace?.getSavedState() ?? lastPdfState,
        };
      }

      function syncAssistantVisibility(): void {
        assistantContainerRef?.classList.toggle("is-collapsed", !assistantOpen);
        assistantContainerRef?.style.setProperty("flex-basis", assistantOpen ? `${assistantWidth}px` : "0px");
        assistantContainerRef?.setAttribute("aria-hidden", String(!assistantOpen));
        if (assistantContainerRef) assistantContainerRef.inert = !assistantOpen;
        if (assistantSplitterRef) assistantSplitterRef.hidden = !assistantOpen;
        if (assistantToggleButton) {
          assistantToggleButton.hidden = assistantOpen;
          assistantToggleButton.setAttribute("aria-expanded", String(assistantOpen));
          const label = assistantHintLabel ? `Suggerimento disponibile: ${assistantHintLabel}` : "Apri assistente AI";
          assistantToggleButton.title = label;
          assistantToggleButton.setAttribute("aria-label", label);
          if (assistantHintLabel) assistantToggleButton.dataset.hint = "true";
          else delete assistantToggleButton.dataset.hint;
        }
      }

      function setAssistantOpen(open: boolean): void {
        if (assistantOpen === open) return;
        assistantOpen = open;
        syncAssistantVisibility();
        persistWorkspaceState();
      }

      function persistWorkspaceState(): void {
        if (!workspaceStateReady) return;
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
          persistTimer = null;
          const state = readWorkspaceState();
          lastPdfState = state.pdf;
          assistantPreferences = state.assistant;
          void context.storage.set("shelldesk-workspace-state", state).catch(() => undefined);
        }, 180);
      }

      function flushWorkspaceState(): Promise<void> {
        if (!workspaceStateReady) return Promise.resolve();
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = null;
        const state = readWorkspaceState();
        lastPdfState = state.pdf;
        assistantPreferences = state.assistant;
        return context.storage.set("shelldesk-workspace-state", state).then(() => undefined).catch(() => undefined);
      }

      // ----------------------------------------------------------------
      // Connection toolbar / status bar
      // ----------------------------------------------------------------
      const statusBar = mountConnectionStatusBar(
        root,
        ctx,
        context.signal,
        () => handleDisconnect(true)
      );

      // ----------------------------------------------------------------
      // Main workspace area (PDF + AI placeholder – Tasks 3 & 4 add here)
      // ----------------------------------------------------------------
      const workspaceArea = document.createElement("div");
      workspaceArea.className = "slp-workspace-area";
      root.appendChild(workspaceArea);

      // ----------------------------------------------------------------
      // Screen routing
      // ----------------------------------------------------------------
      let currentScreen: { dispose?: () => void; refresh?: () => Promise<void> } | null = null;

      function renderMainContent(): void {
        if (pdfWorkspace) flushWorkspaceState();
        currentScreen?.dispose?.();
        currentScreen = null;
        assistantHandle?.dispose();
        assistantHandle = null;
        assistantHintLabel = null;
        assistantContainerRef = null;
        assistantSplitterRef = null;
        assistantToggleButton = null;
        pdfUnsubscribe?.();
        pdfUnsubscribe = null;
        pdfContainerRef = null;
        terminalButton = null;

        // Tear down previous PDF workspace if switching away from connected state
        if (pdfAbortForwarder) context.signal.removeEventListener("abort", pdfAbortForwarder);
        pdfAbortForwarder = null;
        pdfWorkspaceAc?.abort();
        pdfWorkspaceAc = null;
        pdfWorkspace = null;

        // Clear workspaceArea before re-mounting
        clearWorkspaceError();
        workspaceArea.innerHTML = "";

        if (!activeConn) {
          currentScreen = mountConnectionManagerScreen(
            workspaceArea,
            ctx,
            context.signal,
            handleConnected,
            context.workspace.id,
          );
        } else {
          // ---- Connected: PDF workbench + contextual assistant ----
          const contentLayout = document.createElement("div");
          contentLayout.className = "slp-workspace-content";
          workspaceArea.appendChild(contentLayout);

          const pdfContainer = document.createElement("div");
          pdfContainer.className = "slp-pdf-area";
          contentLayout.appendChild(pdfContainer);

          const assistantOpenButton = document.createElement("button");
          assistantOpenButton.type = "button";
          assistantOpenButton.className = "slp-pdf-open-btn slp-assistant-open-btn lh-no-drag";
          assistantOpenButton.setAttribute("aria-label", "Apri assistente AI");
          assistantOpenButton.setAttribute("aria-expanded", String(assistantOpen));
          assistantOpenButton.title = "Apri assistente AI";
          assistantOpenButton.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/><path d="m10 9-3 3 3 3"/></svg>';
          assistantToggleButton = assistantOpenButton;

          pdfWorkspaceAc = new AbortController();
          assistantOpenButton.addEventListener("click", () => setAssistantOpen(true), { signal: pdfWorkspaceAc.signal });
          const mountedAc = pdfWorkspaceAc;
          pdfAbortForwarder = () => mountedAc.abort();
          context.signal.addEventListener("abort", pdfAbortForwarder, { once: true });

          pdfWorkspace = mountPdfWorkspace(pdfContainer, ctx, pdfWorkspaceAc.signal, assistantOpenButton, context.workspace.id);
          pdfContainerRef = pdfContainer;
          const mountedPdf = pdfWorkspace;
          pdfUnsubscribe = mountedPdf.onEvent((event) => {
            if (event.type !== "visible-pages-changed") persistWorkspaceState();
            notifyContextListeners();
          });
          void Promise.all([savedWorkspaceReady, assistantSettingsReady, pdfSettingsReady]).then(async () => {
            if (context.signal.aborted || pdfWorkspace !== mountedPdf) return;
            await mountedPdf.setPersistenceEnabled(pdfWorkspaceSettings.rememberOpenPdfs);
            if (savedWorkspaceState) {
              assistantWidth = Math.min(
                savedWorkspaceState.assistantWidth,
                Math.max(280, contentLayout.clientWidth - 80),
              );
              assistantPreferences = { ...savedWorkspaceState.assistant, ...assistantContextSettings, pedagogicalMode: savedWorkspaceState.assistant.pedagogicalMode };
              assistantOpen = savedWorkspaceState.assistantOpen;
              lastPdfState = savedWorkspaceState.pdf;
              assistantContainer.style.flexBasis = `${assistantWidth}px`;
              syncAssistantVisibility();
              await mountedPdf.restoreState(savedWorkspaceState.pdf);
            } else assistantPreferences = { ...assistantPreferences, ...assistantContextSettings, pedagogicalMode: assistantPreferences.pedagogicalMode };
            assistantHintLabel = null;
            syncAssistantVisibility();
            assistantHandle = mountAssistant({
              container: assistantContainer,
              ctx,
              signal: pdfWorkspaceAc?.signal ?? context.signal,
              getActiveDocument: (options) => pdfWorkspace?.getActiveContext(options) ?? null,
              getTerminalContext: () => {
                if (!activeConn || !terminalPanel) return null;
                const { profile } = activeConn;
                const target = profile.type === "docker"
                  ? `Docker · ${profile.displayName}`
                  : profile.type === "local"
                    ? `Locale · ${profile.displayName}`
                    : `SSH · ${profile.username}@${profile.host}`;
                return { target, output: terminalPanel.getRecentOutput(), episodes: terminalPanel.getRecentEpisodes(), cwd: terminalPanel.getCwd() };
              },
              getTerminalCommandTarget: () => terminalPanel,
              initialPreferences: assistantPreferences,
              onPreferencesChange: (preferences) => {
                assistantPreferences = preferences;
                persistWorkspaceState();
              },
              onClose: () => setAssistantOpen(false),
              workspaceId: context.workspace.id,
              getTargetContainerId: () => activeContainerId,
              defaultPedagogicalMode: assistantContextSettings.pedagogicalMode,
              subscribeContextEvents: (listener) => {
                contextListeners.add(listener);
                return () => contextListeners.delete(listener);
              },
              onHintChange: (label) => {
                assistantHintLabel = label;
                syncAssistantVisibility();
              },
            });
            persistWorkspaceState();
          });

          const splitter = document.createElement("div");
          splitter.className = "slp-workspace-splitter lh-no-drag";
          splitter.setAttribute("role", "separator");
          splitter.setAttribute("aria-orientation", "vertical");
          splitter.setAttribute("aria-label", "Ridimensiona pannello assistente");
          splitter.tabIndex = 0;
          contentLayout.appendChild(splitter);
          const assistantContainer = document.createElement("div");
          assistantContainer.className = "slp-assistant-area slp-assistant-drawer";
          contentLayout.appendChild(assistantContainer);
          assistantContainerRef = assistantContainer;
          assistantSplitterRef = splitter;
          assistantContainer.style.flexBasis = `${assistantWidth}px`;
          syncAssistantVisibility();
          mountWorkspaceSplitter(splitter, contentLayout, assistantContainer, (width) => {
            assistantWidth = width;
            persistWorkspaceState();
          }, pdfWorkspaceAc.signal);
          // Show open-terminal button as a floating action if terminal is not yet open
          if (!terminalPanel) showOpenTerminalButton();
        }
      }

      function handleConnected(conn: ActiveConnection): void {
        connectionAttempt.abort();
        connectionAttempt = new AbortController();
        activeContainerId = undefined;
        terminalPanel?.dispose(true);
        terminalPanel = null;
        notifyContextListeners();
        activeConn = conn;
        statusBar.update(conn);
        renderMainContent();
        // Auto-launch terminal after connecting
        launchTerminal(conn, connectionAttempt.signal, true);
      }

      /** `explicit` is the Disconnect button, as opposed to rolling back a cancelled connection. */
      function handleDisconnect(explicit = false): void {
        const profileId = activeConn?.profile.id;
        connectionAttempt.abort();
        // Kill terminal before disconnecting
        terminalPanel?.dispose(true);
        terminalPanel = null;
        notifyContextListeners();

        // Also kill sessions no panel is showing yet.
        void listSessions()
          .then((sessions) => closeSessions(pickSessions(sessions, { workspaceId: context.workspace.id }).close))
          // Closes this workspace's sessions of the profile only; other workspaces keep theirs.
          .then(() => explicit && profileId ? ctx.call("term-close-connection", { profileId, workspaceId: context.workspace.id }).catch(() => undefined) : undefined)
          .then(() => ctx.call("cm-disconnect", { workspaceId: context.workspace.id }))
          .then(() => {
            activeConn = null;
            activeContainerId = undefined;
            statusBar.update(null);
            renderMainContent();
          }, () => {
            if (context.signal.aborted) return;
            // Still connected: a new terminal needs a signal that is not aborted.
            connectionAttempt = new AbortController();
            showWorkspaceError("Impossibile disconnettersi. Riprova.");
          });
      }

      async function listSessions(): Promise<TerminalSession[]> {
        const result = await ctx.call<ListSessionsResult>("term-list-sessions").catch(() => undefined);
        return result?.sessions ?? [];
      }

      async function closeSessions(ids: SessionId[]): Promise<void> {
        await Promise.all(ids.map((sessionId) => ctx.call("term-close-session", { sessionId }).catch(() => undefined)));
      }

      // A second click must not open a second container picker or terminal.
      const launchOnce = createSingleFlight<AbortSignal, void>();

      function launchTerminal(
        conn: ActiveConnection,
        attemptSignal = connectionAttempt.signal,
        disconnectOnPickerCancel = false,
      ): Promise<void> {
        return launchOnce(attemptSignal, async () => {
          await openTerminal(conn, attemptSignal, disconnectOnPickerCancel);
          // The button was removed by the click, also when the picker was then cancelled.
          if (!terminalPanel && !attemptSignal.aborted && !context.signal.aborted) showOpenTerminalButton();
        });
      }

      async function openTerminal(
        conn: ActiveConnection,
        attemptSignal: AbortSignal,
        disconnectOnPickerCancel: boolean,
      ): Promise<void> {
        const stale = () => context.signal.aborted || attemptSignal.aborted || activeConn?.profile.id !== conn.profile.id || terminalPanel !== null;
        if (stale()) return;
        clearWorkspaceError();
        // Resume the session that outlived a closed window or a workspace switch.
        const { attach, close } = pickSessions(await listSessions(), {
          workspaceId: context.workspace.id,
          connection: conn,
        });
        if (stale()) return;
        void closeSessions(close);
        let containerId = attach?.containerTarget;

        // If Docker without a live session: pick a running container first
        if (conn.type === "docker" && !attach) {
          const dockerProfile = conn.profile as { endpoint: string; contextName?: string };
          try {
            const result = await ctx.call<{ ok: boolean; containers?: ContainerInfo[] }>(
              "cm-list-docker-containers",
              {
                endpoint: dockerProfile.endpoint,
                contextName: dockerProfile.contextName,
              }
            );
            if (stale()) return;

            if (result.ok && result.containers && result.containers.length > 0) {
              containerId = await pickContainer(ctx, result.containers, attemptSignal);
              if (!containerId) {
                if (!context.signal.aborted && disconnectOnPickerCancel) handleDisconnect();
                return;
              }
            } else {
              // No running containers — show error
              showWorkspaceError("Nessun container Docker in esecuzione trovato.");
              return;
            }
          } catch {
            if (context.signal.aborted || attemptSignal.aborted) return;
            showWorkspaceError("Impossibile ottenere la lista dei container Docker.");
            return;
          }
        }

        if (stale()) return;
        activeContainerId = containerId;
        terminalPanel = mountTerminalPanel(
          root,
          ctx,
          conn,
          context.signal,
          containerId,
          showOpenTerminalButton,
          terminalPanelSettings,
          attach?.id,
          context.workspace.id,
        );
        unsubscribeEpisodes?.();
        unsubscribeEpisodes = terminalPanel.onEpisodesChange(notifyContextListeners);
        notifyContextListeners();
        terminalButton?.remove();
        terminalButton = null;
      }

      function clearWorkspaceError(): void {
        workspaceErrorDismiss?.dispose();
        workspaceErrorDismiss = null;
        workspaceErrorText = "";
        workspaceArea.querySelector(".slp-workspace-error")?.remove();
      }

      function showOpenTerminalButton(): void {
        if (!pdfContainerRef || terminalButton || !activeConn || workspaceErrorText) return;
        const openTermBtn = document.createElement("button");
        openTermBtn.type = "button";
        openTermBtn.className = "slp-open-terminal-btn lh-no-drag";
        openTermBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg> Apri Terminale`;
        pdfContainerRef.appendChild(openTermBtn);
        terminalButton = openTermBtn;
        openTermBtn.addEventListener("click", () => {
          clearWorkspaceError();
          if (terminalPanel) terminalPanel.open();
          else if (activeConn) void launchTerminal(activeConn);
          openTermBtn.remove();
          terminalButton = null;
        });
      }

      function showWorkspaceError(message: string): void {
        terminalButton?.remove();
        terminalButton = null;
        workspaceErrorText = message;
        let errEl = workspaceArea.querySelector<HTMLElement>(".slp-workspace-error");
        if (!errEl) {
          errEl = document.createElement("div");
          errEl.className = "slp-workspace-error lh-no-drag";
          errEl.setAttribute("role", "alert");
          const msgEl = document.createElement("span");
          msgEl.className = "slp-workspace-error-message";
          const dismissHost = document.createElement("span");
          dismissHost.className = "slp-workspace-error-dismiss lh-no-drag";
          errEl.append(msgEl, dismissHost);
          workspaceArea.appendChild(errEl);
          workspaceErrorDismiss = ctx.ui.mountButton(dismissHost, {
            label: "Chiudi errore",
            icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg>',
            iconOnly: true,
            variant: "ghost",
            size: "icon-xs",
            title: "Chiudi errore",
            onClick: () => {
              clearWorkspaceError();
              if (!terminalPanel) showOpenTerminalButton();
            },
          }, { signal: context.signal });
        }
        const msgEl = errEl.querySelector<HTMLElement>(".slp-workspace-error-message");
        if (msgEl) msgEl.textContent = message;
      }

      // Bootstrap: check for existing active connection
      void ctx.call<ActiveConnection | null>("cm-get-active", { workspaceId: context.workspace.id }).then((conn) => {
        if (context.signal.aborted) return;
        if (conn) activeConn = conn;
        renderMainContent();
        // After the screen: without a connection the sidebar toggle floats above it.
        statusBar.update(conn);
        if (conn) launchTerminal(conn, connectionAttempt.signal);
      });

      let disposed = false;
      let cleanupPromise: Promise<void> | null = null;
      let rendererAbortListener: (() => void) | null = null;
      const cleanup = (): Promise<void> => {
        if (disposed) return cleanupPromise ?? Promise.resolve();
        disposed = true;
        settingsListeners.delete(settingsListener);
        terminalSettingsListeners.delete(terminalSettingsListener);
        pdfSettingsListeners.delete(pdfSettingsListener);
        if (rendererAbortListener) context.signal.removeEventListener("abort", rendererAbortListener);
        rendererAbortListener = null;
        cleanupPromise = flushWorkspaceState();
        pdfUnsubscribe?.();
        pdfUnsubscribe = null;
        unsubscribeEpisodes?.();
        unsubscribeEpisodes = null;
        contextListeners.clear();
        connectionAttempt.abort();
        currentScreen?.dispose?.();
        terminalPanel?.dispose(false);
        pdfWorkspaceAc?.abort();
        if (pdfAbortForwarder) context.signal.removeEventListener("abort", pdfAbortForwarder);
        pdfAbortForwarder = null;
        assistantHandle?.dispose();
        assistantHandle = null;
        assistantHintLabel = null;
        pdfWorkspace = null;
        clearWorkspaceError();
        statusBar.dispose();
        root.remove();
        return cleanupPromise;
      };

      rendererAbortListener = () => { void cleanup(); };
      context.signal.addEventListener("abort", rendererAbortListener, { once: true });
      return cleanup;
    }
  });

  return () => {
    unregisterMode();
    unregisterSettings?.();
  };
}

function createSettingsRows(
  assistant: AssistantContextSettings,
  terminal: TerminalPanelSettings,
  pdf: PdfWorkspaceSettings,
  saveAssistant: (settings: AssistantContextSettings) => Promise<void>,
  saveTerminal: (settings: TerminalPanelSettings) => Promise<void>,
  savePdf: (settings: PdfWorkspaceSettings) => Promise<void>,
): PluginSettingsSchema["rows"] {
  return [
    {
      key: "rememberOpenPdfs",
      type: "toggle",
      label: "Ripristina i file aperti all’avvio",
      description: "Salva una copia locale dei file aperti nel profilo dell’app, senza inviarla al backend. Disattivando l’opzione, le copie vengono eliminate.",
      value: pdf.rememberOpenPdfs,
      onChange: (value) => savePdf({ rememberOpenPdfs: value }),
    },
    {
      key: "includePdf",
      type: "toggle",
      label: "Includi il PDF attivo",
      description: "Aggiunge il testo delle pagine visibili al contesto inviato all’assistente.",
      value: assistant.includePdf,
      onChange: (value) => saveAssistant({ ...assistant, includePdf: value }),
    },
    {
      key: "includeTerminal",
      type: "toggle",
      label: "Includi l’output recente del terminale",
      description: "Aggiunge l’output recente della sessione terminale al contesto dell’assistente.",
      value: assistant.includeTerminal,
      onChange: (value) => saveAssistant({ ...assistant, includeTerminal: value }),
    },
    {
      key: "proactiveHints",
      type: "toggle",
      label: "Suggerimenti proattivi",
      description: "Mostra un invito a chiedere un indizio quando nel terminale lo stesso errore si ripete. Non invia nulla finché non lo scegli tu.",
      value: resolveProactiveHints(assistant),
      onChange: (value) => saveAssistant({ ...assistant, proactiveHints: value }),
    },
    {
      key: "assistantPermissionMode",
      type: "dropdown",
      label: "Permessi dell’assistente AI",
      description: "Controlla quali strumenti può usare l’AI (lettura PDF, ricerca online, comandi sul terminale).",
      value: assistant.permissionMode,
      options: [
        { value: "read_only", label: "Solo lettura (nessun comando)" },
        { value: "confirm_commands", label: "Assistito (leggi PDF/web, conferma comandi)" },
        { value: "autonomous", label: "Libero arbitrio (autonomia completa)" },
      ],
      onChange: (value) => saveAssistant({
        ...assistant,
        permissionMode: value as AssistantContextSettings["permissionMode"],
      }),
    },
    {
      key: "pedagogicalMode",
      type: "dropdown",
      label: "Modalità didattica predefinita",
      description: "Usata nei workspace che non ne hanno scelta una dal composer.",
      value: assistant.pedagogicalMode,
      options: ASSISTANT_PEDAGOGICAL_MODES.map((mode) => ({ value: mode.value, label: mode.label })),
      onChange: (value) => saveAssistant({ ...assistant, pedagogicalMode: normalizeAssistantPedagogicalMode(value) }),
    },
    {
      key: "terminalAutoHideSeconds",
      type: "number",
      label: "Autoscomparsa della pillola terminale",
      description: "Secondi prima che la bolla in basso a destra scompaia. Usa 0 per disattivare.",
      value: terminal.autoHideSeconds,
      min: 0,
      max: 600,
      step: 5,
      onChange: (value) => saveTerminal({ ...terminal, autoHideSeconds: value }),
    },
    {
      key: "terminalEscapeBehavior",
      type: "dropdown",
      label: "Tasto Esc nel terminale",
      description: "Scegli se Esc deve restare disponibile per Vim e gli altri programmi o ridurre il terminale a pillola.",
      value: terminal.escapeBehavior,
      options: [
        { value: "terminal", label: "Invia al terminale" },
        { value: "collapse", label: "Invia e riduci a pillola" },
      ],
      onChange: (value) => saveTerminal({ ...terminal, escapeBehavior: value as TerminalPanelSettings["escapeBehavior"] }),
    },
    {
      key: "includeLearning",
      type: "toggle",
      label: "Includi il profilo di studio",
      description: "Aggiunge all’assistente lo storico delle verifiche pratiche di questo workspace, così può adattare le spiegazioni.",
      value: assistant.includeLearning !== false,
      onChange: (value) => saveAssistant({ ...assistant, includeLearning: value }),
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Container picker dialog                                              */
/* ------------------------------------------------------------------ */

async function pickContainer(
  ctx: PluginFrontendContext,
  containers: ContainerInfo[],
  signal: AbortSignal,
): Promise<string | undefined> {
  if (signal.aborted) return undefined;

  return new Promise<string | undefined>((resolve) => {
    let settled = false;
    let dialogHandle: ReturnType<PluginFrontendContext["ui"]["openDialog"]> | undefined;
    const onAbort = (): void => finish();
    const finish = (containerId?: string): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(containerId);
      dialogHandle?.dispose();
    };

    dialogHandle = ctx.ui.openDialog(
      {
        title: "Scegli un container Docker",
        content(dialogContainer, dialogSignal) {
          const root = document.createElement("div");
          root.className = "lh-root slp-container-picker";
          const heading = document.createElement("h2");
          heading.className = "slp-container-picker-title";
          heading.textContent = "Dove aprire la shell?";
          const hint = document.createElement("p");
          hint.className = "slp-container-picker-hint";
          hint.textContent = "Seleziona un container attivo. La shell si aprirà al suo interno.";
          root.append(heading, hint);

          const list = document.createElement("div");
          list.className = "slp-container-list";

          if (containers.length === 0) {
            const empty = document.createElement("p");
            empty.className = "slp-container-empty";
            empty.textContent = "Non ci sono container attivi su questo daemon.";
            list.appendChild(empty);
          }

          for (const container of containers) {
            const name = container.name.replace(/^\//, "");
            const row = document.createElement("button");
            row.type = "button";
            row.className = "slp-container-row";

            row.setAttribute("aria-label", `Apri la shell in ${name}, ${container.status}`);
            row.title = container.id;

            const details = document.createElement("span");
            details.className = "slp-container-row-details";
            const nameElement = document.createElement("span");
            nameElement.className = "slp-container-row-name";
            nameElement.textContent = name;
            const idElement = document.createElement("span");
            idElement.className = "slp-container-row-id";
            idElement.textContent = container.id.slice(0, 12);
            details.append(nameElement, idElement);

            const status = document.createElement("span");
            status.className = "slp-container-row-status";
            status.textContent = container.status;
            row.append(details, status);
            row.addEventListener("click", () => finish(container.id), { signal: dialogSignal });
            list.appendChild(row);
          }
          root.appendChild(list);

          const footer = document.createElement("div");
          footer.className = "slp-container-picker-footer";
          const cancelHost = document.createElement("span");
          footer.appendChild(cancelHost);
          root.appendChild(footer);
          const cancelHandle = ctx.ui.mountButton(cancelHost, {
            label: "Annulla",
            variant: "outline",
            size: "sm",
            onClick: () => finish(),
          }, { signal: dialogSignal });
          dialogContainer.appendChild(root);

          dialogSignal.addEventListener("abort", () => finish(), { once: true });
          return () => cancelHandle.dispose();
        },
        onClose: () => finish(),
      },
      { signal },
    );

    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) finish();
  });
}

function parseWorkspaceState(value: unknown): ShellDeskWorkspaceState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const state = value as Partial<ShellDeskWorkspaceState>;
  if (state.version !== 1 || !state.pdf || !Array.isArray(state.pdf.tabs)) return undefined;
  const tabs = state.pdf.tabs
    .filter((tab) => tab && typeof tab.id === "string" && typeof tab.name === "string" && Number.isFinite(tab.currentPage) && Number.isFinite(tab.zoom))
    .slice(0, MAX_DOCUMENT_TABS)
    .map((tab) => ({
      id: tab.id as PdfTabId,
      name: tab.name.slice(0, 300),
      currentPage: Math.max(1, Math.round(tab.currentPage)),
      zoom: Math.min(5, Math.max(0.25, tab.zoom)),
    }));
  const rawPrefs = state.assistant;
  const assistant: AssistantPreferences = {
    includePdf: rawPrefs?.includePdf !== false,
    includeTerminal: rawPrefs?.includeTerminal === true,
    permissionMode: isAssistantPermissionMode(rawPrefs?.permissionMode)
      ? rawPrefs.permissionMode
      : DEFAULT_ASSISTANT_CONTEXT_SETTINGS.permissionMode,
    ...(rawPrefs?.pedagogicalMode === undefined ? {} : { pedagogicalMode: normalizeAssistantPedagogicalMode(rawPrefs.pedagogicalMode) }),
    ...(typeof rawPrefs?.proactiveHints === "boolean" ? { proactiveHints: rawPrefs.proactiveHints } : {}),
    ...(typeof rawPrefs?.includeLearning === "boolean" ? { includeLearning: rawPrefs.includeLearning } : {}),
    systemPrompt: typeof rawPrefs?.systemPrompt === "string" && rawPrefs.systemPrompt.length <= 5_000
      ? rawPrefs.systemPrompt
      : DEFAULT_ASSISTANT_CONTEXT_SETTINGS.systemPrompt,
    ...(typeof rawPrefs?.agentSessionId === "string" && rawPrefs.agentSessionId.trim()
      ? { agentSessionId: rawPrefs.agentSessionId.slice(0, 160) }
      : {}),
    ...(rawPrefs?.model && typeof rawPrefs.model.provider === "string" && typeof rawPrefs.model.id === "string"
      ? { model: { provider: rawPrefs.model.provider.slice(0, 160), id: rawPrefs.model.id.slice(0, 240) } }
      : {}),
    ...(isAssistantThinkingLevel(rawPrefs?.thinkingLevel) ? { thinkingLevel: rawPrefs.thinkingLevel } : {}),
  };
  const assistantWidth = Number.isFinite(state.assistantWidth)
    ? Math.min(720, Math.max(280, Math.round(state.assistantWidth!)))
    : 400;
  return {
    version: 1,
    assistantWidth,
    assistantOpen: state.assistantOpen !== false,
    assistant,
    pdf: {
      tabs,
      activeName: typeof state.pdf.activeName === "string" ? state.pdf.activeName.slice(0, 300) : null,
    },
  };
}

function mountWorkspaceSplitter(
  splitter: HTMLElement,
  layout: HTMLElement,
  assistant: HTMLElement,
  onResize: (width: number) => void,
  signal: AbortSignal,
): void {
  let dragging = false;

  function applyWidth(width: number): void {
    const max = Math.max(280, Math.min(720, layout.clientWidth - 80));
    const clamped = Math.max(280, Math.min(max, Math.round(width)));
    assistant.style.flexBasis = `${clamped}px`;
    splitter.setAttribute("aria-valuenow", String(clamped));
    onResize(clamped);
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragging) return;
    const rect = layout.getBoundingClientRect();
    applyWidth(rect.right - event.clientX);
  }

  function stopDragging(): void {
    if (!dragging) return;
    dragging = false;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", stopDragging);
    window.removeEventListener("pointercancel", stopDragging);
  }

  splitter.addEventListener("pointerdown", (event) => {
    if (signal.aborted) return;
    dragging = true;
    splitter.setPointerCapture?.(event.pointerId);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopDragging, { once: true });
    window.addEventListener("pointercancel", stopDragging, { once: true });
    event.preventDefault();
  });
  splitter.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") { applyWidth(assistant.getBoundingClientRect().width + 16); event.preventDefault(); }
    else if (event.key === "ArrowRight") { applyWidth(assistant.getBoundingClientRect().width - 16); event.preventDefault(); }
  });
  signal.addEventListener("abort", stopDragging, { once: true });
}
