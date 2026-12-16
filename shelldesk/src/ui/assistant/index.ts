import type {
  ModelCatalogResponse,
  PluginFrontendContext,
  PluginModelSpec,
  PluginModelValue,
} from "learnharness-plugin-api";
import { parseProjectedAgentSnapshot, visibleMessages, type ProjectedAgentSnapshot, type ProjectedToolCall } from "../../core/agent-messages.ts";
import { shouldShowTyping } from "../../core/assistant-typing.ts";
import { filterModels } from "../../core/model-search.ts";
import { assistantContextChipLabel, buildAssistantPrompt, describeAssistantContext, formatContextSource, pickAttachedEpisodes, type TerminalContext } from "../../core/assistant-context.ts";
import {
  ASSISTANT_PEDAGOGICAL_MODES,
  DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
  resolvePedagogicalMode,
  resolveProactiveHints,
  type AssistantContextSettings,
  type AssistantPedagogicalMode,
  type AssistantPermissionMode,
} from "../../core/assistant-settings.ts";
import type { TerminalEpisode } from "../../core/terminal-episodes.ts";
import { createTerminalObserver, formatStuckHint, type StuckSignal } from "../../core/terminal-observer.ts";
import type { ActiveDocumentContext } from "../../types/pdf.ts";
import { shouldShowEmptyReplyNote } from "../../core/assistant-empty-reply.ts";
import { classifyFailure, EMPTY_STREAK_STATE, recordFailure, shouldEscalate, type ClassifiedFailure, type StreakState } from "../../core/assistant-failure.ts";
import { isRetryDeadEnd, retryPathOf } from "../../core/assistant-retry.ts";
import { failedToolsNote } from "../../core/tool-steps.ts";
import { mountFullscreenPortal } from "../fullscreen-portal.ts";
import { swapIcon } from "../icon-swap.ts";
import { appendOutcomeToDraft, describeOutcomeForChat, type Reply } from "../../core/learning-view.ts";
import { mountLabCheckCards } from "../learning/lab-check-cards.ts";
import { copyText } from "./clipboard.ts";
import { mountMessageBody, type MessageBody, type TerminalCommandTarget } from "./message-body.ts";
import { mountChatHistory } from "./chat-history.ts";
import { mountFailureBlock } from "./failure-block.ts";
import { mountToolStepList, type ToolStepList } from "./tool-steps.ts";
import { createUserMessage, type UserMessage } from "./user-message.ts";

interface AssistantEntry {
  role: "user" | "assistant";
  text: string;
  toolsKey: string;
  toolCallIds?: ReadonlySet<string>;
  hasRunningTool: boolean;
  element: HTMLElement;
  emptyNote?: HTMLElement;
  toolFailNote?: HTMLElement;
  body?: MessageBody;
  toolsHost?: HTMLElement;
  toolList?: ToolStepList;
  copyButton?: HTMLButtonElement;
  branchButton?: HTMLButtonElement;
  user?: UserMessage;
  /** Raw history range behind the message: edits cut at the start, branches at the end. */
  historyStart?: number;
  historyEnd?: number;
}

const ICON_SEND =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
const ICON_STOP =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const ICON_COPY =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const ICON_CHECK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const ICON_BRANCH =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>';
const ICON_ATTRS = 'width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const MODE_ICONS: Record<AssistantPedagogicalMode, string> = {
  socratic: `<svg ${ICON_ATTRS}><path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></svg>`,
  copilot: `<svg ${ICON_ATTRS}><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>`,
};

const MORE_ICON = `<svg ${ICON_ATTRS}><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>`;

const MODE_DESCRIPTIONS: Record<AssistantPedagogicalMode, string> = {
  socratic: "Ti guida con domande e piccoli esperimenti da provare nel terminale, senza darti subito la soluzione.",
  copilot: "Risponde subito con comandi e aiuto operativo, senza domande guida.",
};

const NEW_CHAT_ICON = `<svg ${ICON_ATTRS}><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4z"/></svg>`;
const HISTORY_ICON = `<svg ${ICON_ATTRS}><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>`;
const TRASH_ICON = `<svg ${ICON_ATTRS}><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const BACK_ICON = `<svg ${ICON_ATTRS}><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`;
const CONTEXT_ICON = `<svg ${ICON_ATTRS}><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>`;

const CLEAR_ARM_MS = 4000;
const STICK_TO_BOTTOM_PX = 48;

export type AssistantPreferences = Omit<AssistantContextSettings, "pedagogicalMode"> & {
  /** Set only once the user picks a mode in this workspace; otherwise the global default applies. */
  pedagogicalMode?: AssistantPedagogicalMode;
  model?: PluginModelValue;
  thinkingLevel?: PluginModelSpec["thinkingLevel"];
  agentSessionId?: string;
};

export interface MountAssistantOptions {
  container: HTMLElement;
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  getActiveDocument: (options?: { light?: boolean }) => ActiveDocumentContext | null;
  getTerminalContext: () => TerminalContext | null;
  getTerminalCommandTarget: () => TerminalCommandTarget | null;
  openPdfPage: (tabId: string | null, page: number) => boolean;
  initialPreferences?: AssistantPreferences;
  onPreferencesChange?: (preferences: AssistantPreferences) => void;
  onClose?: () => void;
  workspaceId?: string;
  getTargetContainerId?: () => string | undefined;
  /** Global default mode, used until the workspace chooses its own. */
  defaultPedagogicalMode?: AssistantPedagogicalMode;
  /** Subscribe to tab, page and terminal-episode changes; replaces polling. Returns unsubscribe. */
  subscribeContextEvents?: (listener: () => void) => () => void;
  /** Current stuck-hint reason, or null when there is none. */
  onHintChange?: (reason: string | null) => void;
}

function createChipChevron(): HTMLSpanElement {
  const chevron = document.createElement("span");
  chevron.className = "copilot-chip-chevron";
  chevron.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  return chevron;
}

export function mountAssistant(options: MountAssistantOptions): { dispose(): void; getPreferences(): AssistantPreferences; setContextSettings(settings: AssistantContextSettings): void } {
  const {
    container, ctx, signal, getActiveDocument, getTerminalContext, getTerminalCommandTarget, openPdfPage,
    initialPreferences, onPreferencesChange, onClose, workspaceId, getTargetContainerId,
    defaultPedagogicalMode, subscribeContextEvents, onHintChange,
  } = options;
  const root = document.createElement("section");
  root.className = "slp-assistant-panel";
  root.setAttribute("aria-label", "Assistente ShellDesk");
  container.appendChild(root);
  let fullscreenPortal: ReturnType<typeof mountFullscreenPortal> | null = null;

  const toolbar = document.createElement("div");
  toolbar.className = "slp-assistant-toolbar lh-no-drag";

  const clearButton = document.createElement("button");
  clearButton.type = "button";
  clearButton.className = "slp-assistant-close slp-assistant-clear lh-no-drag";
  clearButton.setAttribute("aria-label", "Cancella chat");
  clearButton.title = "Cancella chat";
  clearButton.setAttribute("aria-disabled", "true");
  clearButton.innerHTML =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';

  const fullscreenButton = document.createElement("button");
  fullscreenButton.type = "button";
  fullscreenButton.className = "slp-assistant-fullscreen-toggle slp-assistant-close lh-no-drag";
  fullscreenButton.setAttribute("aria-label", "Apri assistente a tutto schermo");
  fullscreenButton.title = "Apri assistente a tutto schermo";
  fullscreenButton.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/></svg>';

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "slp-assistant-close lh-no-drag";
  closeButton.setAttribute("aria-label", "Chiudi assistente AI");
  closeButton.title = "Chiudi assistente AI";
  closeButton.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg>';
  closeButton.addEventListener("click", () => {
    if (fullscreenPortal?.isFullscreen()) fullscreenPortal.setFullscreen(false);
    onClose?.();
  }, { signal });

  const clearConfirm = document.createElement("button");
  clearConfirm.type = "button";
  clearConfirm.className = "lh-pill slp-assistant-clear-confirm lh-no-drag";
  clearConfirm.id = `slp-assistant-clear-confirm-${crypto.randomUUID()}`;
  clearConfirm.textContent = "Cancella chat?";
  clearConfirm.hidden = true;
  clearButton.setAttribute("aria-controls", clearConfirm.id);

  const contextHost = document.createElement("button");
  contextHost.type = "button";
  contextHost.className = "slp-assistant-close slp-assistant-context-btn lh-no-drag";
  contextHost.innerHTML = CONTEXT_ICON;

  const modeHost = document.createElement("button");
  modeHost.type = "button";
  modeHost.className = "copilot-composer-chip copilot-btn-mode lh-no-drag";
  const modeIcons = new Map<AssistantPedagogicalMode, HTMLElement>();
  for (const mode of ASSISTANT_PEDAGOGICAL_MODES) {
    const icon = document.createElement("span");
    icon.className = "slp-assistant-mode-icon";
    icon.innerHTML = MODE_ICONS[mode.value];
    modeIcons.set(mode.value, icon);
    modeHost.appendChild(icon);
  }

  const moreButton = document.createElement("button");
  moreButton.type = "button";
  moreButton.className = "slp-assistant-close slp-assistant-more lh-no-drag";
  moreButton.setAttribute("aria-label", "Altre azioni");
  moreButton.title = "Altre azioni";
  moreButton.setAttribute("aria-haspopup", "menu");
  moreButton.innerHTML = MORE_ICON;

  const newChatButton = document.createElement("button");
  newChatButton.type = "button";
  newChatButton.className = "slp-assistant-close lh-no-drag";
  newChatButton.setAttribute("aria-label", "Nuova chat");
  newChatButton.title = "Nuova chat";
  newChatButton.setAttribute("aria-disabled", "true");
  newChatButton.innerHTML = NEW_CHAT_ICON;

  const historyButton = document.createElement("button");
  historyButton.type = "button";
  historyButton.className = "slp-assistant-close lh-no-drag";
  historyButton.setAttribute("aria-label", "Cronologia chat");
  historyButton.title = "Cronologia chat";
  historyButton.setAttribute("aria-pressed", "false");
  historyButton.innerHTML = HISTORY_ICON;

  const toolbarActions = document.createElement("div");
  toolbarActions.className = "slp-assistant-toolbar-actions lh-no-drag";
  toolbarActions.append(newChatButton, clearButton, historyButton, contextHost);

  const toolbarStart = document.createElement("div");
  toolbarStart.className = "slp-assistant-toolbar-start lh-no-drag";
  toolbarStart.append(moreButton, toolbarActions, clearConfirm);

  toolbar.append(toolbarStart, fullscreenButton, closeButton);
  root.appendChild(toolbar);

  const modelHost = document.createElement("button");
  modelHost.type = "button";
  modelHost.className = "copilot-composer-chip copilot-btn-model lh-no-drag";
  modelHost.setAttribute("aria-label", "Seleziona modello");
  const modelLabel = document.createElement("span");
  modelLabel.className = "copilot-chip-label";
  const modelChevron = createChipChevron();
  modelHost.append(modelLabel, modelChevron);

  const modelPopover = document.createElement("div");
  modelPopover.className = "slp-model-popover lh-no-drag";
  modelPopover.hidden = true;
  const modelSearchWrap = document.createElement("div");
  modelSearchWrap.className = "slp-model-search";
  const modelSearch = document.createElement("input");
  modelSearch.type = "text";
  modelSearch.placeholder = "Cerca modello";
  modelSearch.autocomplete = "off";
  modelSearch.spellcheck = false;
  modelSearch.setAttribute("aria-label", "Cerca modello");
  modelSearch.setAttribute("role", "combobox");
  modelSearch.setAttribute("aria-expanded", "true");
  const modelList = document.createElement("div");
  modelList.className = "slp-model-list";
  modelList.setAttribute("role", "listbox");
  modelList.setAttribute("aria-label", "Seleziona modello");
  modelSearchWrap.insertAdjacentHTML("beforeend", `<svg ${ICON_ATTRS}><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`);
  modelSearchWrap.appendChild(modelSearch);
  modelPopover.append(modelSearchWrap, modelList);
  modelHost.setAttribute("aria-haspopup", "listbox");
  modelHost.setAttribute("aria-expanded", "false");

  const thinkingHost = document.createElement("button");
  thinkingHost.type = "button";
  thinkingHost.className = "copilot-composer-chip copilot-btn-thinking lh-no-drag";
  thinkingHost.setAttribute("aria-label", "Livello di ragionamento");
  const thinkingLabel = document.createElement("span");
  thinkingLabel.className = "copilot-chip-label";
  const thinkingChevron = createChipChevron();
  thinkingHost.append(thinkingLabel, thinkingChevron);

  let workspaceMode: AssistantPedagogicalMode | undefined = initialPreferences?.pedagogicalMode;
  let contextSettings: AssistantContextSettings = {
    includePdf: initialPreferences?.includePdf ?? DEFAULT_ASSISTANT_CONTEXT_SETTINGS.includePdf,
    includeTerminal: initialPreferences?.includeTerminal ?? DEFAULT_ASSISTANT_CONTEXT_SETTINGS.includeTerminal,
    permissionMode: initialPreferences?.permissionMode ?? DEFAULT_ASSISTANT_CONTEXT_SETTINGS.permissionMode,
    pedagogicalMode: resolvePedagogicalMode(initialPreferences?.pedagogicalMode, defaultPedagogicalMode ?? DEFAULT_ASSISTANT_CONTEXT_SETTINGS.pedagogicalMode),
    ...(initialPreferences?.proactiveHints === undefined ? {} : { proactiveHints: initialPreferences.proactiveHints }),
    ...(initialPreferences?.includeLearning === undefined ? {} : { includeLearning: initialPreferences.includeLearning }),
    systemPrompt: initialPreferences?.systemPrompt ?? DEFAULT_ASSISTANT_CONTEXT_SETTINGS.systemPrompt,
  };

  const messages = document.createElement("div");
  messages.className = "slp-assistant-messages";
  const empty = document.createElement("p");
  empty.className = "slp-assistant-empty";
  empty.textContent = "Chiedi una spiegazione sul PDF attivo o sull’output del terminale.";
  const pendingContainer = document.createElement("div");
  pendingContainer.className = "slp-assistant-pending-list";
  messages.append(empty, pendingContainer);
  const typing = document.createElement("div");
  typing.className = "slp-assistant-typing";
  typing.hidden = true;
  typing.setAttribute("aria-hidden", "true");
  typing.innerHTML = "<span></span><span></span><span></span>";

  const composerHost = document.createElement("div");
  composerHost.className = "copilot-composer";
  const composerSurface = document.createElement("div");
  composerSurface.className = "copilot-composer-surface";
  const composerActions = document.createElement("div");
  composerActions.className = "copilot-composer-actions";
  const composerInput = document.createElement("textarea");
  composerInput.className = "copilot-composer-input font-sans lh-no-drag";
  composerInput.rows = 1;
  composerInput.placeholder = "Fai una domanda…";
  composerInput.setAttribute("aria-label", "Messaggio per l’assistente");
  const dictationButton = document.createElement("button");
  dictationButton.type = "button";
  dictationButton.className = "copilot-btn-pill-mic lh-no-drag";
  dictationButton.setAttribute("aria-label", "Avvia dettatura vocale");
  dictationButton.title = "Dettatura vocale";
  dictationButton.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4m-4 0h8"/></svg>';
  const actionButton = document.createElement("button");
  actionButton.type = "button";
  actionButton.className = "slp-assistant-send lh-no-drag";
  composerActions.append(dictationButton, actionButton);
  composerSurface.append(composerInput, composerActions);
  const composerFooter = document.createElement("div");
  composerFooter.className = "copilot-composer-footer lh-no-drag";
  composerFooter.append(modelHost, thinkingHost, modeHost);
  const dictationBar = document.createElement("div");
  dictationBar.className = "slp-dictation-bar lh-no-drag";
  dictationBar.hidden = true;
  const dictationDot = document.createElement("span");
  dictationDot.className = "slp-dictation-dot";
  dictationDot.setAttribute("aria-hidden", "true");
  const dictationMeter = document.createElement("div");
  dictationMeter.className = "slp-dictation-meter";
  dictationMeter.setAttribute("aria-hidden", "true");
  dictationBar.append(dictationDot, dictationMeter);
  composerSurface.insertBefore(dictationBar, composerActions);
  const contextBody = document.createElement("div");
  contextBody.className = "slp-assistant-context-body";
  const contextPanel = document.createElement("div");
  contextPanel.className = "slp-assistant-context-panel lh-no-drag";
  contextPanel.id = `slp-assistant-context-${crypto.randomUUID()}`;
  contextPanel.hidden = true;
  contextPanel.setAttribute("role", "region");
  contextPanel.setAttribute("aria-label", "Contesto inviato all’assistente");
  const contextTitle = document.createElement("div");
  contextTitle.className = "slp-assistant-context-title";
  contextTitle.textContent = "Contesto inviato all’assistente";
  contextPanel.append(contextTitle, contextBody);
  contextHost.setAttribute("aria-controls", contextPanel.id);
  contextHost.setAttribute("aria-expanded", "false");
  const hintPill = document.createElement("div");
  hintPill.className = "lh-pill slp-assistant-hint lh-no-drag";
  hintPill.dataset.icon = "end";
  hintPill.hidden = true;
  const hintSend = document.createElement("button");
  hintSend.type = "button";
  hintSend.className = "slp-assistant-hint-action";
  const hintReason = document.createElement("span");
  hintReason.className = "slp-assistant-hint-reason";
  const hintCta = document.createElement("span");
  hintCta.className = "slp-assistant-hint-cta";
  hintCta.textContent = "Chiedi un indizio";
  hintSend.append(hintReason, hintCta);
  const hintClose = document.createElement("button");
  hintClose.type = "button";
  hintClose.className = "slp-assistant-hint-close";
  hintClose.setAttribute("aria-label", "Nascondi suggerimento");
  hintClose.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  hintPill.append(hintSend, hintClose);
  const sendErrorLine = document.createElement("div");
  const blockingBanner = document.createElement("div");
  const failureHost = document.createElement("div");
  composerHost.append(hintPill, sendErrorLine, blockingBanner, composerSurface, composerFooter, contextPanel);
  const srAnnouncer = document.createElement("div");
  srAnnouncer.className = "slp-assistant-sr-only";
  srAnnouncer.setAttribute("role", "status");
  root.append(messages, composerHost, srAnnouncer);

  // Messages raised in one pass are read as one, so a later one never replaces an earlier one.
  let queuedAnnouncements: string[] = [];
  let announcerToggle = false;
  function announce(text: string): void {
    if (queuedAnnouncements.length === 0) queueMicrotask(flushAnnouncements);
    queuedAnnouncements.push(text);
  }
  function flushAnnouncements(): void {
    const text = `${queuedAnnouncements.join(". ")}.`;
    queuedAnnouncements = [];
    // A repeated message needs a changed text to be read again.
    announcerToggle = !announcerToggle;
    srAnnouncer.textContent = announcerToggle ? text : `${text}\u00a0`;
  }
  const historyHost = document.createElement("div");
  historyHost.className = "slp-chat-history-host";
  root.insertBefore(historyHost, messages);

  fullscreenPortal = mountFullscreenPortal(root, "slp-assistant-fullscreen", signal, (isFullscreen) => {
    fullscreenButton.title = isFullscreen ? "Esci da tutto schermo" : "Apri assistente a tutto schermo";
    fullscreenButton.setAttribute("aria-label", fullscreenButton.title);
    fullscreenButton.setAttribute("aria-pressed", String(isFullscreen));
    swapIcon(fullscreenButton, isFullscreen
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v5H3m13-5v5h5M3 16h5v5m13-5h-5v5"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/></svg>');
  });
  fullscreenButton.addEventListener("click", () => {
    fullscreenPortal?.setFullscreen(!fullscreenPortal.isFullscreen());
  }, { signal });

  const dictationHost = document.createElement("div");
  dictationHost.style.display = "none";
  dictationHost.setAttribute("aria-hidden", "true");
  root.appendChild(dictationHost);

  let modelValue: PluginModelValue | undefined = initialPreferences?.model;
  let thinkingValue: PluginModelSpec["thinkingLevel"] = initialPreferences?.thinkingLevel;
  let agentSessionId: string | undefined = initialPreferences?.agentSessionId;
  let catalog: ModelCatalogResponse | null = null;
  let busy = false;
  let waitingForInput = false;
  let draft = "";
  let disposed = false;
  let stickToBottom = true;
  let clearArmTimer: ReturnType<typeof setTimeout> | undefined;
  let awaitingToolIds: ReadonlySet<string> = new Set();
  let lastPendingKey = "";
  let retryDeadEnd = false;
  /** Episodes attached to the last send, so a resend of a stuck-hint prompt keeps them. */
  let lastSentEpisodes: readonly TerminalEpisode[] | undefined;
  let lastTurn: { failure: ClassifiedFailure; escalated: boolean; path: "run" | "resend" | "none" } | null = null;
  /** The student pressed Stop during the current run, so an interruption is theirs and not the backend's. */
  let stopRequested = false;
  let lastStatus: ProjectedAgentSnapshot["status"] | null = null;
  let streakState: StreakState = EMPTY_STREAK_STATE;
  let runId = 0;
  let catalogFailure: ClassifiedFailure | null = null;
  let sessionFailure: ClassifiedFailure | null = null;
  const feedbackTimers = new Set<ReturnType<typeof setTimeout>>();
  const renderedEntries: AssistantEntry[] = [];
  const pendingActionHandles: Array<ReturnType<PluginFrontendContext["ui"]["mountButton"]>> = [];
  const widgetAc = new AbortController();
  const widgetSignal = AbortSignal.any ? AbortSignal.any([signal, widgetAc.signal]) : signal;

  const labChecks = workspaceId === undefined ? null : mountLabCheckCards({
    ctx,
    signal,
    workspaceId,
    getSessionId: () => agentSessionId,
    getContainerId: () => getTargetContainerId?.(),
    findAnchor: (toolCallId) => renderedEntries.find((entry) => entry.toolCallIds?.has(toolCallId))?.element ?? null,
    placeAtEnd: (element) => messages.insertBefore(element, pendingContainer),
    onOutcome: (check, outcome) => insertOutcome(describeOutcomeForChat(check.title, outcome)),
  });

  messages.addEventListener("scroll", () => {
    stickToBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < STICK_TO_BOTTOM_PX;
  }, { signal: widgetSignal });

  const CLEAR_ARMED_ANNOUNCEMENT = "Conferma con «Cancella chat?» oppure premi Esc per annullare.";
  function setClearArmed(armed: boolean): void {
    clearTimeout(clearArmTimer);
    clearConfirm.hidden = !armed;
    clearButton.setAttribute("aria-expanded", String(armed));
    if (armed) {
      srAnnouncer.textContent = CLEAR_ARMED_ANNOUNCEMENT;
      clearConfirm.focus();
      clearArmTimer = setTimeout(() => {
        if (clearConfirm.contains(document.activeElement)) clearButton.focus();
        setClearArmed(false);
      }, CLEAR_ARM_MS);
    } else if (srAnnouncer.textContent === CLEAR_ARMED_ANNOUNCEMENT) {
      srAnnouncer.textContent = "";
    }
  }
  clearButton.addEventListener("click", () => {
    if (clearButton.getAttribute("aria-disabled") === "true") return;
    setClearArmed(clearConfirm.hidden);
  }, { signal: widgetSignal });
  clearConfirm.addEventListener("click", () => {
    setClearArmed(false);
    void handleClearChat();
  }, { signal: widgetSignal });
  toolbar.addEventListener("focusout", (event) => {
    if (!(event.relatedTarget instanceof Node && toolbar.contains(event.relatedTarget))) setClearArmed(false);
  }, { signal: widgetSignal });
  toolbar.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || clearConfirm.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    setClearArmed(false);
    clearButton.focus();
  }, { signal: widgetSignal });

  modelHost.addEventListener("click", () => {
    if (!catalog || busy || modelHost.getAttribute("aria-disabled") === "true") return;
    if (modelPopover.hidden) openModelPopover(); else closeModelPopover(true);
  }, { signal: widgetSignal });

  let modelActive = 0;
  let modelVisible: ModelCatalogResponse["models"] = [];

  function openModelPopover(): void {
    modelSearch.value = "";
    if (modelPopover.parentElement !== document.body) document.body.appendChild(modelPopover);
    placeModelPopover();
    modelPopover.hidden = false;
    modelHost.setAttribute("aria-expanded", "true");
    renderModelList();
    modelSearch.focus();
  }

  function placeModelPopover(): void {
    const anchor = modelHost.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(360, window.innerWidth - margin * 2);
    const left = Math.min(Math.max(anchor.left, margin), window.innerWidth - width - margin);
    modelPopover.style.width = `${width}px`;
    modelPopover.style.left = `${left}px`;
    modelPopover.style.bottom = `${Math.max(window.innerHeight - anchor.top + 8, margin)}px`;
    modelPopover.style.maxHeight = `${Math.min(320, Math.max(anchor.top - 16, 160))}px`;
  }

  function closeModelPopover(restoreFocus = false): void {
    if (modelPopover.hidden) return;
    modelPopover.hidden = true;
    modelHost.setAttribute("aria-expanded", "false");
    if (restoreFocus) modelHost.focus();
  }

  function renderModelList(): void {
    modelVisible = filterModels(catalog?.models ?? [], modelSearch.value);
    const selectedIndex = modelVisible.findIndex((m) => m.provider === modelValue?.provider && m.id === modelValue?.id);
    modelActive = modelSearch.value.trim() || selectedIndex < 0 ? 0 : selectedIndex;
    modelList.replaceChildren();
    if (modelVisible.length === 0) {
      const none = document.createElement("div");
      none.className = "slp-model-empty";
      none.textContent = "Nessun modello trovato";
      modelList.appendChild(none);
      return;
    }
    modelVisible.forEach((model, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "slp-model-option";
      option.setAttribute("role", "option");
      option.dataset.index = String(index);
      const selected = model.provider === modelValue?.provider && model.id === modelValue?.id;
      option.setAttribute("aria-selected", String(selected));
      option.dataset.active = String(index === modelActive);
      const name = document.createElement("span");
      name.className = "slp-model-option-name";
      name.textContent = model.name || model.id;
      const provider = document.createElement("span");
      provider.className = "slp-model-option-provider";
      provider.textContent = model.provider;
      option.append(name, provider);
      option.addEventListener("pointermove", () => setModelActive(index, false), { signal: widgetSignal });
      option.addEventListener("click", () => chooseModel(index), { signal: widgetSignal });
      modelList.appendChild(option);
    });
    modelList.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }

  function setModelActive(index: number, scroll: boolean): void {
    if (index === modelActive || modelVisible.length === 0) return;
    modelActive = index;
    modelList.querySelectorAll<HTMLElement>(".slp-model-option").forEach((el, i) => {
      el.dataset.active = String(i === index);
      if (scroll && i === index) el.scrollIntoView({ block: "nearest" });
    });
  }

  function chooseModel(index: number): void {
    const model = modelVisible[index];
    if (!model) return;
    closeModelPopover(true);
    selectModel(model);
  }

  modelSearch.addEventListener("input", renderModelList, { signal: widgetSignal });
  modelSearch.addEventListener("keydown", (event) => {
    const count = modelVisible.length;
    if (event.key === "ArrowDown" && count) {
      event.preventDefault();
      setModelActive((modelActive + 1) % count, true);
    } else if (event.key === "ArrowUp" && count) {
      event.preventDefault();
      setModelActive((modelActive - 1 + count) % count, true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      chooseModel(modelActive);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeModelPopover(true);
    }
  }, { signal: widgetSignal });
  window.addEventListener("resize", () => { if (!modelPopover.hidden) placeModelPopover(); }, { signal: widgetSignal });
  document.addEventListener("pointerdown", (event) => {
    if (modelPopover.hidden) return;
    const target = event.target as Node | null;
    if (target && (modelPopover.contains(target) || modelHost.contains(target))) return;
    closeModelPopover();
  }, { capture: true, signal: widgetSignal });

  thinkingHost.addEventListener("click", () => {
    if (!catalog || busy || !isReasoningModel()) return;
    const selected = catalog.models.find((model) => model.provider === modelValue?.provider && model.id === modelValue.id);
    if (!selected || selected.supportedLevels.length === 0) return;
    ctx.ui.openMenu(thinkingHost, {
      label: "Livello di ragionamento",
      preferredSide: "up",
      items: selected.supportedLevels.map((level) => ({
        key: level,
        label: level,
        onSelect: () => {
          thinkingValue = level;
          syncModelControls();
          publishPreferences();
        },
      })),
    }, { signal: widgetSignal });
  }, { signal: widgetSignal });

  function openModelPicker(): void {
    if (modelHost.getAttribute("aria-disabled") === "true") return;
    modelHost.click();
  }

  modeHost.addEventListener("click", () => {
    if (busy || modeHost.getAttribute("aria-disabled") === "true") return;
    const index = ASSISTANT_PEDAGOGICAL_MODES.findIndex((mode) => mode.value === contextSettings.pedagogicalMode);
    const next = ASSISTANT_PEDAGOGICAL_MODES[(index + 1) % ASSISTANT_PEDAGOGICAL_MODES.length]!;
    workspaceMode = next.value;
    contextSettings = { ...contextSettings, pedagogicalMode: next.value };
    syncModelControls();
    publishPreferences();
  }, { signal: widgetSignal });

  const modeTip = document.createElement("div");
  modeTip.className = "slp-assistant-tip";
  modeTip.id = "slp-assistant-mode-tip";
  modeTip.setAttribute("role", "tooltip");
  const modeTipTitle = document.createElement("div");
  modeTipTitle.className = "slp-assistant-tip-title";
  const modeTipBody = document.createElement("div");
  modeTipBody.className = "slp-assistant-tip-body";
  modeTip.append(modeTipTitle, modeTipBody);
  root.appendChild(modeTip);
  modeHost.setAttribute("aria-describedby", modeTip.id);

  let modeTipTimer: ReturnType<typeof setTimeout> | undefined;
  const showModeTip = (delay: number): void => {
    clearTimeout(modeTipTimer);
    modeTipTimer = setTimeout(() => {
      const rootRect = root.getBoundingClientRect();
      const buttonRect = modeHost.getBoundingClientRect();
      const maxLeft = Math.max(8, rootRect.width - modeTip.offsetWidth - 8);
      modeTip.style.left = `${Math.min(Math.max(8, buttonRect.left - rootRect.left - 8), maxLeft)}px`;
      modeTip.style.bottom = `${rootRect.bottom - buttonRect.top + 8}px`;
      modeTip.classList.add("is-visible");
    }, delay);
  };
  const hideModeTip = (): void => {
    clearTimeout(modeTipTimer);
    modeTip.classList.remove("is-visible");
  };
  modeHost.addEventListener("pointerenter", () => showModeTip(350), { signal: widgetSignal });
  modeHost.addEventListener("pointerleave", hideModeTip, { signal: widgetSignal });
  modeHost.addEventListener("focus", () => showModeTip(0), { signal: widgetSignal });
  modeHost.addEventListener("blur", hideModeTip, { signal: widgetSignal });

  moreButton.addEventListener("click", () => {
    ctx.ui.openMenu(moreButton, {
      label: "Altre azioni",
      preferredSide: "down",
      items: [
        { key: "new", label: "Nuova chat", icon: NEW_CHAT_ICON, disabled: newChatButton.getAttribute("aria-disabled") === "true", onSelect: () => newChatButton.click() },
        { key: "clear", label: "Cancella chat", icon: TRASH_ICON, disabled: clearButton.getAttribute("aria-disabled") === "true", onSelect: () => clearButton.click() },
        chatHistory.isOpen()
          ? { key: "history", label: "Torna alla chat", icon: BACK_ICON, onSelect: () => historyButton.click() }
          : { key: "history", label: "Cronologia chat", icon: HISTORY_ICON, onSelect: () => historyButton.click() },
        { key: "context", label: "Contesto inviato", icon: CONTEXT_ICON, onSelect: () => contextHost.click() },
      ],
    }, { signal: widgetSignal });
  }, { signal: widgetSignal });

  const chatHistory = mountChatHistory({
    ctx,
    signal: widgetSignal,
    host: historyHost,
    getCurrentId: () => agentSessionId,
    lockReason: () => busy ? "Attendi la fine della risposta per cambiare chat." : null,
    openChat: openSavedChat,
    deleteCurrent: () => resetChat(true),
    onVisibilityChange: (open) => {
      root.classList.toggle("is-history-open", open);
      historyButton.setAttribute("aria-pressed", String(open));
      historyButton.classList.toggle("is-open", open);
      if (open) {
        setContextOpen(false);
        closeModelPopover(false);
      } else {
        composerInput.focus();
      }
    },
  });
  historyButton.addEventListener("click", () => {
    if (chatHistory.isOpen()) chatHistory.close(); else chatHistory.open();
  }, { signal: widgetSignal });
  newChatButton.addEventListener("click", () => {
    if (newChatButton.getAttribute("aria-disabled") === "true") return;
    chatHistory.close();
    void startNewChat();
  }, { signal: widgetSignal });

  function setContextOpen(open: boolean): void {
    if (open === !contextPanel.hidden) return;
    if (open) refreshContextPreview(true);
    contextPanel.hidden = !open;
    contextHost.setAttribute("aria-expanded", String(open));
    contextHost.classList.toggle("is-open", open);
  }
  contextHost.addEventListener("click", () => setContextOpen(contextPanel.hidden), { signal: widgetSignal });
  document.addEventListener("pointerdown", (event) => {
    const target = event.target instanceof Node ? event.target : null;
    if (!contextPanel.hidden && !contextPanel.contains(target) && !contextHost.contains(target)) setContextOpen(false);
  }, { capture: true, signal: widgetSignal });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || contextPanel.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    setContextOpen(false);
    contextHost.focus();
  }, { capture: true, signal: widgetSignal });

  const failureBlock = mountFailureBlock(failureHost, {
    ctx,
    signal: widgetSignal,
    sendErrorHost: sendErrorLine,
    bannerHost: blockingBanner,
    onRetryTurn: retryLast,
    onChangeModel: openModelPicker,
    onRetryBlocking: (failure) => {
      if (failure.kind === "catalog-unavailable" || failure.kind === "no-model") loadCatalog();
      else initSession();
    },
  });

  let dictationActive = false;
  let dictationStopping = false;
  let lastDictationError: string | null = null;
  const METER_CELLS = 48;
  const METER_TICK_MS = 60;
  let meterLevels: number[] = new Array(METER_CELLS).fill(0);
  let meterCells: HTMLSpanElement[] = [];
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  let meterResize: ResizeObserver | undefined;
  const fitMeter = () => {
    const count = Math.max(8, Math.min(METER_CELLS, Math.floor(dictationMeter.clientWidth / 4)));
    if (count === meterCells.length) return;
    meterCells = Array.from({ length: count }, (_, i) => {
      const cell = document.createElement("span");
      cell.style.setProperty("--i", String(i));
      return cell;
    });
    dictationMeter.replaceChildren(...meterCells);
    paintMeter();
  };
  const paintMeter = () => {
    const visible = meterLevels.slice(-meterCells.length);
    meterCells.forEach((cell, i) => { cell.style.height = `${2 + Math.round((visible[i] ?? 0) * 14)}px`; });
  };
  const rmsToMeter = (rms: number) => {
    if (!(rms > 0)) return 0;
    return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 50) / 40));
  };
  const startMicMeter = () => {
    if (meterTimer) return;
    meterLevels = new Array(METER_CELLS).fill(0);
    meterResize = new ResizeObserver(fitMeter);
    meterResize.observe(dictationMeter);
    fitMeter();
    meterTimer = setInterval(() => {
      meterLevels = [...meterLevels.slice(1), rmsToMeter(dictationHandle.getLevel?.() ?? 0)];
      paintMeter();
    }, METER_TICK_MS);
  };
  const stopMicMeter = () => {
    clearInterval(meterTimer);
    meterTimer = undefined;
    meterResize?.disconnect();
    meterResize = undefined;
  };
  const DICTATION_BAR_EXIT_MS = 160;
  const composerPlaceholder = composerInput.placeholder;
  let dictationBarShown = false;
  let dictationBarExitTimer: ReturnType<typeof setTimeout> | undefined;
  const setDictationBar = (show: boolean) => {
    if (show === dictationBarShown) return;
    dictationBarShown = show;
    clearTimeout(dictationBarExitTimer);
    if (show) {
      dictationBar.classList.remove("is-leaving");
      dictationBar.hidden = false;
      composerHost.classList.add("is-dictating");
      startMicMeter();
      return;
    }
    stopMicMeter();
    dictationBar.classList.add("is-leaving");
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    dictationBarExitTimer = setTimeout(() => {
      dictationBar.hidden = true;
      dictationBar.classList.remove("is-leaving");
      composerHost.classList.remove("is-dictating");
      meterCells = [];
      dictationMeter.replaceChildren();
    }, reduceMotion ? 0 : DICTATION_BAR_EXIT_MS);
  };
  const stopDictation = () => {
    if (!dictationActive || dictationStopping) return;
    setDictationBar(false);
    dictationHandle.toggle();
  };
  widgetSignal.addEventListener("abort", () => {
    stopMicMeter();
    clearTimeout(dictationBarExitTimer);
  }, { once: true });
  const dictationHandle = ctx.ui.mountDictation(dictationHost, {
    onTranscript(text) {
      draft = `${draft}${draft && !draft.endsWith(" ") ? " " : ""}${text}`;
      composerInput.value = draft;
      autoGrowComposer();
      syncActionButton();
    },
    onStateChange(state) {
      dictationActive = state.active;
      dictationStopping = state.phase === "stopping";
      setDictationBar(state.phase === "connecting" || state.phase === "recording");
      composerInput.placeholder = dictationStopping ? "Trascrizione in corso…" : composerPlaceholder;
      dictationButton.classList.toggle("is-recording", state.active);
      dictationButton.setAttribute("aria-pressed", String(state.active));
      dictationButton.setAttribute("aria-label", state.active ? "Ferma dettatura" : "Avvia dettatura vocale");
      dictationButton.title = state.error ?? (state.active ? "Ferma dettatura" : "Dettatura vocale");
      if (state.error && state.error !== lastDictationError) rejectSend(state.error, "Dettatura non riuscita");
      lastDictationError = state.error ?? null;
    },
  }, { signal: widgetSignal });
  dictationButton.addEventListener("click", () => {
    if (dictationButton.getAttribute("aria-disabled") === "true") return;
    if (dictationActive) stopDictation();
    else dictationHandle.toggle();
  }, { signal: widgetSignal });
  composerInput.addEventListener("input", () => {
    draft = composerInput.value;
    autoGrowComposer();
    syncActionButton();
  }, { signal: widgetSignal });
  actionButton.addEventListener("click", () => {
    if (actionButton.getAttribute("aria-disabled") === "true") return;
    if (busy) void stop();
    else void send();
  }, { signal: widgetSignal });
  composerInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }, { signal: widgetSignal });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!clearConfirm.hidden) {
      event.preventDefault();
      setClearArmed(false);
      return;
    }
    if (!contextPanel.hidden) return;
    if (dictationActive) {
      event.preventDefault();
      stopDictation();
      return;
    }
    if (!busy) return;
    event.preventDefault();
    void stop();
  }, { signal: widgetSignal });

  const unsubscribe = ctx.onNotification((event) => {
    if (event.topic !== "ai-agent-snapshot") return;
    const snapshot = parseProjectedAgentSnapshot(event.data);
    if (!snapshot || snapshot.sessionId !== agentSessionId) return;
    applySnapshot(snapshot);
  });

  let catalogLoading = false;
  let sessionLoading = false;
  function syncBannerPending(): void {
    failureBlock.setBannerPending(catalogLoading || sessionLoading);
  }

  function loadCatalog(): void {
    if (catalogLoading || signal.aborted || disposed) return;
    catalogLoading = true;
    syncBannerPending();
    void ctx.call<ModelCatalogResponse>("ai-get-model-catalog").then((result) => {
      if (signal.aborted || disposed) return;
      catalog = result;
      const preferred = modelValue ?? result.defaults?.model;
      const available = (preferred && result.models.find((m) => m.provider === preferred.provider && m.id === preferred.id))
        ?? result.models[0];
      if (available) {
        catalogFailure = null;
        modelValue = { provider: available.provider, id: available.id };
        const preferredThinking = initialPreferences?.thinkingLevel ?? result.defaults?.thinkingLevel;
        thinkingValue = preferredThinking && available.supportedLevels.includes(preferredThinking)
          ? preferredThinking
          : available.supportedLevels.includes("medium") ? "medium" : available.supportedLevels[0];
        syncModelControls();
        publishPreferences();
      } else {
        catalogFailure = classifyFailure({ origin: "no-model" });
        syncModelControls();
      }
      renderBlocking();
    }).catch((error: unknown) => {
      if (signal.aborted || disposed) return;
      catalogFailure = classifyFailure({ origin: "catalog", error: errorText(error) });
      syncModelControls();
      renderBlocking();
    }).finally(() => {
      catalogLoading = false;
      if (!disposed) syncBannerPending();
    });
  }

  function initSession(): void {
    if (sessionLoading || signal.aborted || disposed) return;
    sessionLoading = true;
    syncBannerPending();
    void ctx.call<{ ok: boolean; error?: string; snapshot?: ProjectedAgentSnapshot }>("ai-agent-init", {
      sessionId: agentSessionId,
    }).then((result) => {
      if (signal.aborted || disposed) return;
      if (!result.ok || !result.snapshot) {
        sessionFailure = classifyFailure({ origin: "session-init", error: result.error });
        syncModelControls();
        renderBlocking();
        return;
      }
      sessionFailure = null;
      const changed = agentSessionId !== result.snapshot.sessionId;
      agentSessionId = result.snapshot.sessionId;
      if (changed) publishPreferences();
      applySnapshot(result.snapshot);
      syncModelControls();
      renderBlocking();
    }).catch((error: unknown) => {
      if (signal.aborted || disposed) return;
      sessionFailure = classifyFailure({ origin: "session-init", error: errorText(error) });
      syncModelControls();
      renderBlocking();
    }).finally(() => {
      sessionLoading = false;
      if (!disposed) syncBannerPending();
    });
  }

  function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function blockingFailure(): ClassifiedFailure | null {
    return catalogFailure ?? sessionFailure;
  }

  function renderBlocking(): void {
    failureBlock.showBanner(blockingFailure());
  }

  function rejectSend(error: string, title?: string): void {
    failureBlock.showSendError(classifyFailure({ origin: "send-rejected", error }), title);
  }

  window.addEventListener("focus", () => {
    if (catalogFailure?.kind === "no-model") loadCatalog();
  }, { signal: widgetSignal });

  loadCatalog();
  initSession();

  function disposeEntry(entry: AssistantEntry): void {
    entry.user?.dispose();
    entry.body?.dispose();
    entry.toolList?.dispose();
    entry.toolsHost?.remove();
    entry.element.remove();
  }

  function createEntry(role: "user" | "assistant", text: string, complete: boolean, askedFor: string | null, toolCalls?: ProjectedToolCall[]): AssistantEntry {
    const entryEl = document.createElement("article");
    entryEl.className = `slp-assistant-message slp-assistant-message--${role}`;
    if (role === "user") {
      const entry: AssistantEntry = { role, text, toolsKey: "", hasRunningTool: false, element: entryEl };
      const user = createUserMessage(text, {
        ctx,
        signal: widgetSignal,
        edit: (next) => editFrom(entry, next),
        remove: () => removeFrom(entry),
        hasFollowing: () => renderedEntries.at(-1) !== entry,
      });
      entry.user = user;
      entry.element = user.element;
      messages.insertBefore(user.element, pendingContainer);
      return entry;
    }
    const toolsHost = document.createElement("div");
    toolsHost.className = "slp-assistant-tools";
    const markdownHost = document.createElement("div");
    markdownHost.className = "slp-assistant-markdown";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "slp-assistant-copy lh-no-drag";
    copyButton.hidden = !text;
    copyButton.innerHTML = ICON_COPY;
    setCopyLabel(copyButton, false);
    const branchButton = document.createElement("button");
    branchButton.type = "button";
    branchButton.className = "slp-assistant-copy slp-assistant-branch lh-no-drag";
    branchButton.hidden = !text;
    branchButton.innerHTML = ICON_BRANCH;
    branchButton.title = "Dirama in una nuova chat";
    branchButton.setAttribute("aria-label", "Dirama in una nuova chat da questa risposta");
    const emptyNote = document.createElement("p");
    emptyNote.className = "slp-assistant-empty-reply";
    emptyNote.textContent = "Il modello non ha restituito alcun testo.";
    emptyNote.hidden = true;
    const toolFailNote = document.createElement("p");
    toolFailNote.className = "slp-assistant-tool-fail-note";
    toolFailNote.hidden = true;
    entryEl.append(markdownHost, emptyNote, toolFailNote, copyButton, branchButton);
    entryEl.hidden = text.trim() === "";
    const body = mountMessageBody(markdownHost, {
      ctx,
      signal: widgetSignal,
      getTerminal: getTerminalCommandTarget,
    });
    body.update(text, complete, askedFor);
    messages.insertBefore(entryEl, pendingContainer);
    messages.insertBefore(toolsHost, entryEl);
    const entry: AssistantEntry = {
      role,
      text,
      toolsKey: "",
      hasRunningTool: false,
      element: entryEl,
      emptyNote,
      toolFailNote,
      body,
      toolsHost,
      toolList: mountToolStepList(toolsHost, {
        ctx,
        signal: widgetSignal,
        revealLabCheck: (toolCallId) => labChecks?.reveal(toolCallId),
        openPdfPage,
        announce,
      }),
      copyButton,
      branchButton,
    };
    syncToolCalls(entry, toolCalls ?? []);
    copyButton.addEventListener("click", () => void copyEntry(entry), { signal: widgetSignal });
    branchButton.addEventListener("click", () => void branchFrom(entry), { signal: widgetSignal });
    return entry;
  }

  function setCopyLabel(button: HTMLButtonElement, copied: boolean, failed = false): void {
    const label = failed ? "Copia non riuscita" : copied ? "Risposta copiata" : "Copia risposta";
    button.title = label;
    button.setAttribute("aria-label", label);
    const swapped = button.classList.contains("is-copied") !== copied;
    swapIcon(button, copied ? ICON_CHECK : ICON_COPY, swapped);
    button.classList.toggle("is-copied", copied);
  }

  async function copyEntry(entry: AssistantEntry): Promise<void> {
    const button = entry.copyButton;
    if (!button || !entry.text) return;
    const copied = await copyText(entry.text);
    setCopyLabel(button, copied, !copied);
    const timer = setTimeout(() => {
      feedbackTimers.delete(timer);
      if (!disposed) setCopyLabel(button, false);
    }, 1500);
    feedbackTimers.add(timer);
  }

  function syncToolCalls(entry: AssistantEntry, toolCalls: ProjectedToolCall[]): void {
    if (!entry.toolList) return;
    const key = JSON.stringify([toolCalls, toolCalls.filter((call) => awaitingToolIds.has(call.id)).map((call) => call.id)]);
    if (entry.toolsKey === key) return;
    entry.toolsKey = key;
    entry.toolCallIds = new Set(toolCalls.map((call) => call.id));
    entry.hasRunningTool = toolCalls.some((call) => call.outcome.status === "running");
    entry.toolList.sync(toolCalls, awaitingToolIds);
  }

  function applySnapshot(snapshot: ProjectedAgentSnapshot): void {
    if (disposed) return;
    const wasBusy = busy;
    const previousStatus = lastStatus;
    lastStatus = snapshot.status;
    if (snapshot.status === "running" && !wasBusy) {
      stopRequested = false;
      runId += 1;
    }
    busy = snapshot.status === "running";
    waitingForInput = snapshot.status === "waiting" && snapshot.pendingCommands.length > 0;
    awaitingToolIds = new Set(snapshot.pendingCommands.map((item) => item.toolCallId));
    if (snapshot.status === "idle") {
      scheduleLearningRefresh();
      refreshContextPreview();
    }
    dictationButton.setAttribute("aria-disabled", String(busy));
    syncModelControls();

    const nextMessages = visibleMessages(snapshot.messages);
    let divergeIndex = renderedEntries.length;
    for (let i = 0; i < Math.min(renderedEntries.length, nextMessages.length); i++) {
      if (renderedEntries[i]!.role !== nextMessages[i]!.role) {
        divergeIndex = i;
        break;
      }
    }

    if (divergeIndex < renderedEntries.length) {
      const removed = renderedEntries.splice(divergeIndex);
      for (const entry of removed) disposeEntry(entry);
    }
    while (renderedEntries.length > nextMessages.length) {
      const removed = renderedEntries.pop();
      if (removed) disposeEntry(removed);
    }

    // Each reply inherits the terminal its question was asked for.
    let askedFor: string | null = null;
    for (let i = 0; i < nextMessages.length; i++) {
      const msg = nextMessages[i]!;
      if (msg.role === "user") askedFor = msg.terminalTarget ?? null;
      let entry = renderedEntries[i];
      const complete = !busy || i < nextMessages.length - 1;
      if (!entry) {
        entry = createEntry(msg.role, msg.text, complete, askedFor, msg.toolCalls);
        renderedEntries.push(entry);
      } else if (msg.role === "user") {
        if (entry.text !== msg.text) {
          entry.text = msg.text;
          entry.user?.update(msg.text);
        }
      } else {
        if (entry.text !== msg.text) {
          entry.text = msg.text;
          if (entry.copyButton) entry.copyButton.hidden = !msg.text;
          if (entry.branchButton) entry.branchButton.hidden = !msg.text;
        }
        entry.body?.update(msg.text, complete, askedFor);
        syncToolCalls(entry, msg.toolCalls ?? []);
      }

      entry.historyStart = msg.historyStart;
      entry.historyEnd = msg.historyEnd;
      const isLast = i === nextMessages.length - 1;
      entry.user?.setLocked(busy || msg.historyStart === undefined);
      // A reply still waiting for a command approval cannot be split off yet.
      entry.branchButton?.setAttribute("aria-disabled", String(busy || (isLast && waitingForInput) || msg.historyEnd === undefined));

      if (msg.role === "assistant" && entry.emptyNote) {
        const showNote = shouldShowEmptyReplyNote({
          status: snapshot.status,
          isLast: i === nextMessages.length - 1,
          text: msg.text,
        });
        entry.emptyNote.hidden = !showNote;
        const toolNote = i === nextMessages.length - 1 && snapshot.status === "idle" ? failedToolsNote(msg.toolCalls ?? []) : null;
        if (entry.toolFailNote) {
          entry.toolFailNote.textContent = toolNote ?? "";
          entry.toolFailNote.hidden = toolNote === null;
        }
        entry.element.hidden = msg.text.trim() === "" && !showNote && toolNote === null;
      }
    }

    renderPendingCommands(snapshot.pendingCommands);
    syncFailure(snapshot, previousStatus);

    const hasContent = nextMessages.length > 0 || snapshot.pendingCommands.length > 0;
    if (hasContent) {
      if (empty.isConnected) empty.remove();
    } else if (!empty.isConnected) {
      messages.insertBefore(empty, pendingContainer);
    }
    clearButton.setAttribute("aria-disabled", String(busy || !hasContent));
    newChatButton.setAttribute("aria-disabled", String(busy || !hasContent));

    labChecks?.sync();
    syncTyping();
    if (stickToBottom) messages.scrollTop = messages.scrollHeight;
    if (wasBusy && !busy && snapshot.status === "idle") announce("Risposta completata");
  }

  function syncTyping(): void {
    typing.hidden = !shouldShowTyping({ busy, last: renderedEntries.at(-1) });
    messages.setAttribute("aria-busy", String(busy));
    if (busy) messages.insertBefore(typing, pendingContainer);
  }

  /** Prefills a lab check outcome; the student decides whether to send it and may edit it first. */
  function insertOutcome(line: string): void {
    draft = appendOutcomeToDraft(draft, line);
    composerInput.value = draft;
    autoGrowComposer();
    syncActionButton();
    const focused = document.activeElement;
    const inOtherField = (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) && focused !== composerInput;
    if (!inOtherField) {
      composerInput.focus();
      composerInput.setSelectionRange(draft.length, draft.length);
    }
    srAnnouncer.textContent = "Esito inserito nel messaggio: premi Invio per inviarlo all’assistente.";
  }

  function renderPendingCommands(pending: ProjectedAgentSnapshot["pendingCommands"]): void {
    const key = JSON.stringify(pending);
    if (key === lastPendingKey) return;
    lastPendingKey = key;
    for (const handle of pendingActionHandles.splice(0)) handle.dispose();
    pendingContainer.innerHTML = "";

    for (const item of pending) {
      const card = document.createElement("div");
      card.className = "slp-assistant-pending-card";

      const title = document.createElement("div");
      title.className = "slp-assistant-pending-title";
      title.textContent = "Conferma esecuzione comando";

      const code = document.createElement("code");
      code.className = "slp-assistant-pending-code";
      code.textContent = item.command || "(comando vuoto)";

      card.append(title, code);
      if (item.reason) {
        const reason = document.createElement("p");
        reason.className = "slp-assistant-pending-reason";
        reason.textContent = item.reason;
        card.appendChild(reason);
      }

      const actions = document.createElement("div");
      actions.className = "slp-assistant-pending-actions lh-no-drag";
      card.appendChild(actions);
      pendingContainer.appendChild(card);

      let settled = false;
      let approveHandle: ReturnType<PluginFrontendContext["ui"]["mountButton"]>;
      let rejectHandle: ReturnType<PluginFrontendContext["ui"]["mountButton"]>;

      const submitDecision = async (approved: boolean) => {
        if (settled || !agentSessionId) return;
        settled = true;
        approveHandle.update({ disabled: true });
        rejectHandle.update({ disabled: true });
        srAnnouncer.textContent = approved ? "Esecuzione comando in corso…" : "Comando rifiutato.";
        const ok = await answerTool(item.toolCallId, approved);
        if (!ok && !disposed) {
          settled = false;
          approveHandle.update({ disabled: false });
          rejectHandle.update({ disabled: false });
        }
      };

      approveHandle = ctx.ui.mountButton(actions, {
        label: "Esegui",
        variant: "default",
        size: "xs",
        onClick: () => void submitDecision(true),
      }, { signal: widgetSignal });

      rejectHandle = ctx.ui.mountButton(actions, {
        label: "Rifiuta",
        variant: "outline",
        size: "xs",
        onClick: () => void submitDecision(false),
      }, { signal: widgetSignal });

      pendingActionHandles.push(approveHandle, rejectHandle);
    }
  }

  /** Resolves true when the answer went through; false leaves the confirmation buttons to come back. */
  async function answerTool(toolCallId: string, approved: boolean): Promise<boolean> {
    if (!agentSessionId) {
      rejectSend("Sessione assistente non disponibile.");
      return false;
    }
    try {
      const result = await ctx.call<{ ok: boolean; error?: string; snapshot?: ProjectedAgentSnapshot }>(
        "ai-agent-answer",
        {
          sessionId: agentSessionId,
          toolCallId,
          approved,
          requestId: crypto.randomUUID(),
          containerId: getTargetContainerId?.(),
          workspaceId,
        },
      );
      if (disposed) return false;
      if (result.ok && result.snapshot) {
        failureBlock.hideSendError();
        applySnapshot(result.snapshot);
        return true;
      }
      rejectSend(result.ok ? "Risposta dell’assistente non valida." : result.error || "Impossibile inviare la risposta.");
      return false;
    } catch (error) {
      if (!disposed) rejectSend(errorText(error));
      return false;
    }
  }

  function showSession(snapshot: ProjectedAgentSnapshot): void {
    agentSessionId = snapshot.sessionId;
    publishPreferences();
    for (const entry of renderedEntries.splice(0)) disposeEntry(entry);
    lastPendingKey = "";
    lastSentEpisodes = undefined;
    stickToBottom = true;
    failureBlock.hideSendError();
    applySnapshot(snapshot);
  }

  /** Start an empty chat; with discard the current one is deleted instead of kept in the history. */
  async function resetChat(discard: boolean): Promise<string | null> {
    if (busy) return "Attendi la fine della risposta.";
    const fallback = discard ? "Impossibile cancellare la chat." : "Impossibile creare una nuova chat.";
    try {
      const result = await ctx.call<{ ok: boolean; error?: string; snapshot?: ProjectedAgentSnapshot }>("ai-agent-reset", {
        sessionId: agentSessionId,
        discard,
      });
      if (disposed) return null;
      if (result.ok && result.snapshot) {
        showSession(result.snapshot);
        return null;
      }
      return result.error || fallback;
    } catch (error) {
      return errorText(error) || fallback;
    }
  }

  async function handleClearChat(): Promise<void> {
    const error = await resetChat(true);
    if (error && !disposed) rejectSend(error);
  }

  async function startNewChat(): Promise<void> {
    const error = await resetChat(false);
    if (disposed) return;
    if (error) {
      rejectSend(error);
      return;
    }
    srAnnouncer.textContent = "Nuova chat.";
    composerInput.focus();
  }

  type CutResult = { ok: boolean; error?: string; snapshot?: ProjectedAgentSnapshot };

  /** Cut the history right before a user message; the view follows the shorter chat. */
  async function rewindTo(entry: AssistantEntry): Promise<string | null> {
    if (busy) return "Attendi la fine della risposta.";
    if (!agentSessionId || entry.historyStart === undefined) return "Questo messaggio non si può più modificare.";
    try {
      const result = await ctx.call<CutResult>("ai-agent-rewind", { sessionId: agentSessionId, messageCount: entry.historyStart });
      if (disposed) return null;
      if (!result.ok || !result.snapshot) return result.error || "Impossibile modificare la chat.";
      lastSentEpisodes = undefined;
      failureBlock.hideSendError();
      applySnapshot(result.snapshot);
      return null;
    } catch (error) {
      return errorText(error) || "Impossibile modificare la chat.";
    }
  }

  async function editFrom(entry: AssistantEntry, text: string): Promise<string | null> {
    if (!modelValue) return "Seleziona prima un modello AI.";
    const blocked = blockingFailure();
    if (blocked) return blocked.title;
    const error = await rewindTo(entry);
    if (error || disposed) return error;
    const sent = await send({ override: text });
    // The message was already cut from the chat: whatever the agent did not take goes back to the composer.
    if (!sent && !disposed) {
      restoreUnsentDraft(text);
      composerInput.focus();
    }
    return null;
  }

  async function removeFrom(entry: AssistantEntry): Promise<string | null> {
    const error = await rewindTo(entry);
    if (disposed) return null;
    if (error) {
      rejectSend(error, "Messaggio non eliminato");
      return error;
    }
    srAnnouncer.textContent = "Messaggio eliminato.";
    composerInput.focus();
    return null;
  }

  async function branchFrom(entry: AssistantEntry): Promise<void> {
    const button = entry.branchButton;
    if (!button || button.getAttribute("aria-disabled") === "true" || !agentSessionId || entry.historyEnd === undefined) return;
    button.setAttribute("aria-disabled", "true");
    try {
      const result = await ctx.call<CutResult>("ai-agent-branch", { sessionId: agentSessionId, messageCount: entry.historyEnd });
      if (disposed) return;
      if (!result.ok || !result.snapshot) {
        button.setAttribute("aria-disabled", "false");
        rejectSend(result.error || "Impossibile diramare la chat.");
        return;
      }
      showSession(result.snapshot);
      srAnnouncer.textContent = "Chat diramata: stai scrivendo nella nuova chat.";
      composerInput.focus();
    } catch (error) {
      if (disposed) return;
      button.setAttribute("aria-disabled", "false");
      rejectSend(errorText(error) || "Impossibile diramare la chat.");
    }
  }

  async function openSavedChat(id: string): Promise<string | null> {
    if (busy) return "Attendi la fine della risposta.";
    try {
      const result = await ctx.call<{ ok: boolean; error?: string; snapshot?: ProjectedAgentSnapshot }>("ai-agent-open", {
        sessionId: id,
        previousSessionId: agentSessionId,
      });
      if (disposed) return null;
      if (!result.ok || !result.snapshot) return result.error || "Impossibile aprire la chat.";
      showSession(result.snapshot);
      return null;
    } catch (error) {
      return errorText(error) || "Impossibile aprire la chat.";
    }
  }

  function getPreferences(): AssistantPreferences {
    return {
      ...contextSettings,
      pedagogicalMode: workspaceMode,
      model: modelValue,
      thinkingLevel: thinkingValue,
      agentSessionId,
    };
  }

  function setContextSettings(settings: AssistantContextSettings): void {
    contextSettings = { ...settings, pedagogicalMode: resolvePedagogicalMode(workspaceMode, settings.pedagogicalMode) };
    syncModelControls();
    refreshLearning(0);
    refreshContextPreview();
    refreshHint();
  }

  let learningSummary: { text: string; sourceLabel: string; items: string[] } | undefined;
  let learningFetchedAt = 0;
  let learningFetching = false;
  /** Bumped on a profile reset so a fetch that started before it cannot write its stale summary back. */
  let learningEpoch = 0;
  function refreshLearning(minAgeMs: number): void {
    if (workspaceId === undefined || contextSettings.includeLearning === false || learningFetching) return;
    if (Date.now() - learningFetchedAt < minAgeMs) return;
    learningFetching = true;
    const epoch = learningEpoch;
    void ctx.call<Reply<{ text: string; sourceLabel: string; items: string[] }>>("learning-get-summary", { workspaceId })
      .then((result) => {
        if (epoch !== learningEpoch) return;
        learningSummary = result.ok ? { text: result.text, sourceLabel: result.sourceLabel, items: result.items } : undefined;
      })
      .catch(() => { if (epoch === learningEpoch) learningSummary = undefined; })
      .finally(() => {
        learningFetching = false;
        learningFetchedAt = Date.now();
        if (disposed) return;
        if (epoch !== learningEpoch) refreshLearning(0);
        refreshContextPreview();
      });
  }
  function scheduleLearningRefresh(): void {
    refreshLearning(5_000);
  }
  const unsubscribeLearningReset = ctx.onNotification((event) => {
    if (event.topic !== "learning-profile-reset" || disposed) return;
    learningEpoch += 1;
    learningSummary = undefined;
    refreshLearning(0);
    refreshContextPreview();
  });

  let contextPreviewKey = "";
  /** `full` reads the editor content (sensitive-file check, truncation notice); the chip refresh stays name-only. */
  function refreshContextPreview(full = false): void {
    const described = describeAssistantContext(currentContextSelection(full));
    const { notices, learningItems } = described;
    const sources = described.sources.map(formatContextSource);
    const key = JSON.stringify([described.sources, notices, learningItems]);
    if (key === contextPreviewKey) return;
    contextPreviewKey = key;
    const label = assistantContextChipLabel(described.sources);
    contextHost.dataset.empty = String(sources.length === 0);
    contextHost.title = [...sources, ...notices].join("\n") || "Nessuna fonte verrà inviata con la prossima domanda.";
    contextHost.setAttribute("aria-label", `${label}. Mostra il contesto inviato all’assistente`);
    const sections: HTMLElement[] = [];
    if (!sources.length) {
      const empty = document.createElement("p");
      empty.className = "slp-assistant-context-empty";
      empty.textContent = "Nessuna fonte verrà inviata con la prossima domanda.";
      sections.push(empty);
    }
    for (const [items, className] of [[sources, "slp-assistant-context-sources"], [notices, "slp-assistant-context-notices"]] as const) {
      if (!items.length) continue;
      const list = document.createElement("ul");
      list.className = className;
      for (const item of items) {
        const li = document.createElement("li");
        li.textContent = item;
        list.append(li);
      }
      sections.push(list);
      if (items === sources && learningItems.length) {
        const details = document.createElement("ul");
        details.className = "slp-assistant-context-learning";
        for (const item of learningItems) {
          const li = document.createElement("li");
          li.textContent = item;
          details.append(li);
        }
        sections.push(details);
      }
    }
    contextBody.replaceChildren(...sections);
  }

  function currentContextSelection(full: boolean, attachedEpisodes?: readonly TerminalEpisode[]) {
    const active = getActiveDocument(full ? undefined : { light: true });
    const pdfContext = active?.kind === "pdf" ? active : null;
    return {
      includePdf: contextSettings.includePdf,
      includeTerminal: contextSettings.includeTerminal,
      ...(contextSettings.includeLearning === undefined ? {} : { includeLearning: contextSettings.includeLearning }),
      ...(learningSummary ? { learning: learningSummary } : {}),
      document: active?.kind === "text" ? { name: active.name, content: active.content, dirty: active.dirty } : undefined,
      pdf: pdfContext ? {
        name: pdfContext.name,
        visiblePages: pdfContext.visiblePages,
        totalPages: pdfContext.totalPages,
        text: pdfContext.visibleText,
        hasText: pdfContext.visibleText ? true : null,
      } : undefined,
      terminal: getTerminalContext() ?? undefined,
      ...(attachedEpisodes?.length ? { attachedEpisodes } : {}),
    };
  }

  function publishPreferences(): void {
    onPreferencesChange?.(getPreferences());
  }

  function assembleContext(question: string, attachedEpisodes?: readonly TerminalEpisode[]) {
    const selection = currentContextSelection(true, attachedEpisodes);
    const terminalTargetKey = getTerminalCommandTarget()?.getTarget()?.key;
    const built = buildAssistantPrompt({
      question,
      systemPrompt: contextSettings.systemPrompt,
      ...selection,
      ...(terminalTargetKey ? { terminalTargetKey } : {}),
    });
    const pdfContext = contextSettings.includePdf && selection.pdf ? getActiveDocument({ light: true }) : null;
    refreshContextPreview(true);
    return { built, pdfContext: pdfContext?.kind === "pdf" ? pdfContext : null };
  }

  function autoGrowComposer(): void {
    composerInput.style.height = "auto";
    const scrollHeight = composerInput.scrollHeight;
    composerInput.style.height = `${scrollHeight}px`;
    composerInput.style.overflowY = composerInput.scrollHeight > 160 ? "auto" : "hidden";
  }

  /** Resolves true only when the message was dispatched to the agent. */
  async function send(sendOptions: { override?: string; attachedEpisodes?: readonly TerminalEpisode[] } = {}): Promise<boolean> {
    const { override, attachedEpisodes } = sendOptions;
    if (busy || waitingForInput || !agentSessionId || blockingFailure()) return false;
    if (dictationActive) {
      try {
        await dictationHandle.finish();
      } catch (error) {
        rejectSend(errorText(error) || "Dettatura non disponibile.", "Dettatura non riuscita");
        return false;
      }
      if (busy || waitingForInput || disposed) return false;
    }
    const question = (override ?? draft).trim();
    if (!question || !modelValue) return false;

    const { built, pdfContext } = assembleContext(question, attachedEpisodes);
    lastSentEpisodes = attachedEpisodes;
    const unsentDraft = override === undefined ? draft : undefined;
    if (override === undefined) {
      draft = "";
      composerInput.value = "";
      autoGrowComposer();
    }
    return dispatch({ userMessage: built.userMessage, pdfContext, unsentDraft, resume: false });
  }

  /**
   * Re-runs the last turn. When the history already ends with the prompt the backend just continues it;
   * otherwise the question is sent again with the context assembled now.
   */
  function retryLast(): void {
    if (busy || waitingForInput || !agentSessionId || !modelValue || blockingFailure()) return;
    const question = renderedEntries.findLast((entry) => entry.role === "user")?.text.trim();
    if (!question) return;
    if (lastTurn?.path === "run") {
      const active = getActiveDocument({ light: true });
      void dispatch({ userMessage: question, pdfContext: contextSettings.includePdf && active?.kind === "pdf" ? active : null, unsentDraft: undefined, resume: true });
      return;
    }
    const { built, pdfContext } = assembleContext(question, lastSentEpisodes);
    void dispatch({ userMessage: built.userMessage, pdfContext, unsentDraft: undefined, resume: true });
  }

  async function dispatch(request: {
    userMessage: string;
    pdfContext: { tabId?: string; name?: string } | null;
    unsentDraft: string | undefined;
    resume: boolean;
  }): Promise<boolean> {
    const { userMessage, pdfContext, unsentDraft, resume } = request;
    busy = true;
    stopRequested = false;
    runId += 1;
    stickToBottom = true;
    setContextOpen(false);
    if (!resume) clearFailure();
    failureBlock.hideSendError();
    dictationButton.setAttribute("aria-disabled", "true");
    syncModelControls();
    srAnnouncer.textContent = "";
    syncTyping();

    const fail = (message: string, reason?: unknown): void => {
      if (signal.aborted || disposed) return;
      busy = false;
      if (resume && isRetryDeadEnd(reason)) retryDeadEnd = true;
      if (resume && lastTurn) showTurnFailure();
      dictationButton.setAttribute("aria-disabled", "false");
      if (unsentDraft !== undefined) restoreUnsentDraft(unsentDraft);
      syncModelControls();
      syncTyping();
      rejectSend(message);
    };

    try {
      const result = await ctx.call<{ ok: boolean; error?: string; reason?: string; snapshot?: ProjectedAgentSnapshot }>("ai-agent-send", {
        sessionId: agentSessionId,
        requestId: crypto.randomUUID(),
        model: modelValue,
        thinkingLevel: thinkingValue,
        userMessage,
        resume,
        workspaceId,
        activePdfTabId: pdfContext?.tabId,
        activePdfName: pdfContext?.name,
        containerId: getTargetContainerId?.(),
        pedagogicalMode: contextSettings.pedagogicalMode,
      });
      if (result.ok && result.snapshot) {
        if (resume) retryDeadEnd = false;
        applySnapshot(result.snapshot);
      } else if (!result.ok) {
        fail(result.error || "La richiesta non è stata avviata.", result.reason);
      } else {
        fail("Risposta dell’assistente non valida.");
      }
      return result.ok;
    } catch (error) {
      fail(errorText(error));
      return false;
    }
  }

  /** Puts back a message the agent did not take. Text typed since the send goes after it, so nothing is lost. */
  function restoreUnsentDraft(unsent: string): void {
    draft = draft.trim() === "" ? unsent : `${unsent}\n${draft}`;
    composerInput.value = draft;
    autoGrowComposer();
    syncActionButton();
  }

  async function stop(): Promise<void> {
    if (!agentSessionId) return;
    stopRequested = true;
    let failed = false;
    try {
      const result = await ctx.call<{ ok?: boolean } | undefined>("ai-agent-abort", { sessionId: agentSessionId });
      failed = result?.ok === false;
    } catch {
      failed = true;
    }
    if (failed && !disposed) {
      stopRequested = false;
      rejectSend("Impossibile interrompere la risposta.");
    }
  }

  function isReasoningModel(): boolean {
    return Boolean(catalog?.models.some((m) => m.provider === modelValue?.provider && m.id === modelValue?.id && m.reasoning));
  }

  function selectModel(model: ModelCatalogResponse["models"][number]): void {
    modelValue = { provider: model.provider, id: model.id };
    if (!model.reasoning) {
      thinkingValue = undefined;
    } else if (!thinkingValue || !model.supportedLevels.includes(thinkingValue)) {
      thinkingValue = model.supportedLevels.includes("medium") ? "medium" : model.supportedLevels[0];
    }
    syncModelControls();
    publishPreferences();
  }

  function syncActionButton(): void {
    const blocked = blockingFailure();
    const label = busy ? "Interrompi generazione" : "Invia messaggio";
    if (actionButton.dataset.mode !== (busy ? "stop" : "send")) {
      const firstRender = actionButton.dataset.mode === undefined;
      actionButton.dataset.mode = busy ? "stop" : "send";
      swapIcon(actionButton, busy ? ICON_STOP : ICON_SEND, !firstRender);
    }
    actionButton.title = busy ? "Interrompi (Esc)" : blocked ? blocked.title : label;
    actionButton.setAttribute("aria-label", label);
    actionButton.setAttribute("aria-disabled", String(!busy && (waitingForInput || !modelValue || !draft.trim() || blocked !== null)));
  }

  function syncModelControls(): void {
    syncActionButton();
    modelLabel.textContent = modelValue?.id ?? "Modello";
    modelHost.title = modelValue ? `${modelValue.provider} · ${modelValue.id}` : "Seleziona modello";
    modelHost.setAttribute("aria-disabled", String(!catalog || busy));
    const activeIndex = Math.max(0, ASSISTANT_PEDAGOGICAL_MODES.findIndex((mode) => mode.value === contextSettings.pedagogicalMode));
    const activeMode = ASSISTANT_PEDAGOGICAL_MODES[activeIndex]!;
    const nextMode = ASSISTANT_PEDAGOGICAL_MODES[(activeIndex + 1) % ASSISTANT_PEDAGOGICAL_MODES.length]!;
    for (const [value, icon] of modeIcons) icon.classList.toggle("is-active", value === activeMode.value);
    modeHost.dataset.mode = activeMode.value;
    modeTipTitle.textContent = `Modalità ${activeMode.label}`;
    modeTipBody.textContent = MODE_DESCRIPTIONS[activeMode.value];
    modeHost.setAttribute("aria-label", `Modalità ${activeMode.label}. Clicca per passare a ${nextMode.label}`);
    modeHost.setAttribute("aria-disabled", String(busy));
    thinkingLabel.textContent = thinkingValue ?? "off";
    const selected = catalog?.models.find((model) => model.provider === modelValue?.provider && model.id === modelValue?.id);
    thinkingHost.setAttribute("aria-disabled", String(busy || !selected?.reasoning || selected.supportedLevels.length === 0));
    syncHintAvailability();
  }

  function clearFailure(): void {
    retryDeadEnd = false;
    lastTurn = null;
    failureBlock.clearTurn();
  }

  function showTurnFailure(): void {
    if (!lastTurn) return;
    const { failure, escalated, path } = lastTurn;
    failureBlock.showTurn(failure, escalated, {
      canRetry: path !== "none" && !retryDeadEnd,
      retryNote: path === "resend" ? "Riprova ripete la domanda con il contesto attuale." : "Riprova riprende la richiesta originale.",
    });
  }

  function syncFailure(snapshot: ProjectedAgentSnapshot, previousStatus: ProjectedAgentSnapshot["status"] | null): void {
    const { status } = snapshot;
    if (status !== "error" && status !== "interrupted") {
      if (status === "idle") streakState = EMPTY_STREAK_STATE;
      clearFailure();
      return;
    }
    const last = snapshot.messages.at(-1);
    const failure = classifyFailure({
      origin: "generation",
      status,
      error: snapshot.error,
      userStopped: stopRequested,
      emptyText: last?.role === "assistant" && last.text.trim() === "" && (last.toolCalls?.length ?? 0) === 0,
    });
    const modelKey = modelValue ? `${modelValue.provider}:${modelValue.id}` : "";
    streakState = recordFailure(streakState, { kind: failure.kind, modelKey, runId, restored: previousStatus === null });
    lastTurn = { failure, escalated: shouldEscalate(failure, streakState.streak), path: retryPathOf(snapshot.messages) };
    showTurnFailure();
    if (failureHost.parentElement !== messages || failureHost.nextElementSibling !== pendingContainer) {
      messages.insertBefore(failureHost, pendingContainer);
    }
  }

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribeContextEvents = subscribeContextEvents?.(() => {
    if (refreshTimer !== undefined || disposed) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (disposed) return;
      refreshContextPreview();
      refreshHint();
    }, 100);
  });

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    unsubscribeContextEvents?.();
    clearTimeout(refreshTimer);
    clearTimeout(clearArmTimer);
    clearTimeout(modeTipTimer);
    for (const timer of feedbackTimers) clearTimeout(timer);
    feedbackTimers.clear();
    failureBlock.dispose();
    fullscreenPortal?.dispose();
    widgetAc.abort();
    modelPopover.remove();
    unsubscribe();
    unsubscribeLearningReset();
    dictationHandle.dispose();
    for (const entry of renderedEntries) {
      entry.user?.dispose();
      entry.body?.dispose();
      entry.toolList?.dispose();
    }
    for (const handle of pendingActionHandles) handle.dispose();
    root.remove();
  }

  const observer = createTerminalObserver();
  let activeSignal: StuckSignal | null = null;

  function hintUnavailableReason(): string | null {
    if (busy || waitingForInput) return "Disponibile quando l’assistente ha finito";
    const blocked = blockingFailure();
    if (blocked) return blocked.title;
    if (!modelValue) return "Seleziona un modello per chiedere un indizio";
    if (!agentSessionId) return "Assistente non ancora pronto";
    return null;
  }

  function syncHintAvailability(): void {
    const unavailable = hintUnavailableReason();
    hintSend.setAttribute("aria-disabled", String(unavailable !== null));
    hintSend.title = unavailable ?? hintReason.textContent;
  }

  function setHint(signal: StuckSignal | null): void {
    const appeared = signal !== null && activeSignal === null;
    activeSignal = signal;
    hintPill.hidden = signal === null;
    const reason = signal ? formatStuckHint(signal).reason : "";
    hintReason.textContent = reason;
    hintSend.setAttribute("aria-label", `${reason}. Chiedi un indizio all’assistente`);
    if (appeared) srAnnouncer.textContent = `Suggerimento disponibile: ${reason}`;
    onHintChange?.(signal ? reason : null);
    syncHintAvailability();
  }

  function refreshHint(): void {
    const episodes = getTerminalContext()?.episodes;
    if (activeSignal) {
      const latestFinished = episodes?.findLast((ep) => ep.endedAt !== null);
      const recovered = latestFinished?.exitCode === 0;
      const { episodeId } = activeSignal;
      const stuckEpisode = episodes?.find((ep) => ep.id === episodeId);
      if (!resolveProactiveHints(contextSettings) || !episodes || recovered || !stuckEpisode) setHint(null);
      return;
    }
    if (!resolveProactiveHints(contextSettings) || !episodes) return;
    setHint(observer.evaluate(episodes, Date.now()));
  }

  hintSend.addEventListener("click", () => {
    if (!activeSignal || hintUnavailableReason() !== null) return;
    const { key, episodeId } = activeSignal;
    const { prompt } = formatStuckHint(activeSignal);
    const attachedEpisodes = pickAttachedEpisodes(getTerminalContext()?.episodes ?? [], episodeId);
    void send({ override: prompt, attachedEpisodes }).then((sent) => {
      if (!sent) return;
      observer.dismiss(key, Date.now());
      setHint(null);
    });
  }, { signal });
  hintClose.addEventListener("click", () => {
    if (activeSignal) observer.dismiss(activeSignal.key, Date.now());
    setHint(null);
  }, { signal });

  const refreshPanel = () => {
    refreshLearning(15_000);
    refreshContextPreview();
    refreshHint();
  };
  refreshPanel();

  signal.addEventListener("abort", dispose, { once: true });
  syncModelControls();
  return { dispose, getPreferences, setContextSettings };
}
