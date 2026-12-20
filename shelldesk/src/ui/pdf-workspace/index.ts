/**
 * PDF Workspace — Tab bar + per-tab PDF.js viewer.
 * Task 3 deliverable: multi-tab PDF viewer usable independently of the AI assistant.
 *
 * Architecture:
 *   - Each tab owns one PDF.js PDFDocumentProxy and renders into a scrollable canvas container.
 *   - Tab state (page, zoom) survives tab switches; only the active canvas is visible.
 *   - Text extraction is performed lazily per page; results are stored in PdfTabState.
 *   - No raw PDF bytes are written to workspace storage; only PdfTabMeta is persisted.
 *
 * Lifecycle: all DOM nodes and PDF.js resources are cleaned up on dispose().
 */

import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountFullscreenPortal } from "../fullscreen-portal.ts";
import { mountDocumentEditor, type DocumentEditorHandle } from "../document-editor.ts";
import { confirmAction } from "../confirm-action.ts";
import { swapIcon } from "../icon-swap.ts";
import {
  clearCachedPdfs,
  deleteCachedPdf,
  deleteCachedTextDraft,
  getCachedPdf,
  getCachedTextDraft,
  saveCachedPdf,
  setCachedTextDraft,
} from "./pdf-document-cache.ts";
import type { LocalFileHandle } from "../../types/local-file.ts";
import { calculateTabLayout } from "../../core/pdf-tab-layout.ts";
import {
  canOpenDocument,
  classifyLocalFile,
  decodeTextFile,
  MAX_DOCUMENT_TABS,
  MAX_TEXT_FILE_BYTES,
} from "../../core/local-documents.ts";
import type {
  ActivePdfContext,
  ActiveTextContext,
  PdfTabMeta,
  PdfTabId,
  PdfTabState,
  PdfWorkspaceSavedState,
  PdfWorkspaceEvent,
  PdfWorkspaceHandle,
} from "../../types/pdf.ts";
import {
  buildVisibleText,
  clampPage,
  clampZoom,
  createTabState,
  newTabId,
  tabStateToMeta,
  ZOOM_PRESETS,
} from "../../core/pdf-logic.ts";

// The build ships the matching worker as a public plugin asset; no CDN request is needed.
pdfjs.GlobalWorkerOptions.workerSrc = new URL("./assets/pdf.worker.min.js", import.meta.url).toString();

/** Internal live tab: state + DOM + PDF.js document. */
interface LiveTab {
  state: PdfTabState;
  doc: PDFDocumentProxy | null;
  /** Outer wrapper (shown/hidden on tab switch). */
  viewerEl: HTMLElement;
  /** Scrollable inner container that holds canvas stacks. */
  canvasArea: HTMLElement;
  /** Abort controller for in-progress renders. */
  renderAc: AbortController;
  /** Current render task (may be null). */
  renderTask: RenderTask | null;
  /** True while the initial document render is creating the page stack. */
  isRendering: boolean;
  rerenderAfterInitial: boolean;
  renderQueue?: Promise<void>;
  tabShellEl: HTMLElement;
  tabBtnEl: HTMLButtonElement;
  closeBtnEl: HTMLButtonElement;
}


interface LocalTextTab {
  id: PdfTabId;
  name: string;
  value: string;
  savedValue: string;
  dirty: boolean;
  saving: boolean;
  handle: LocalFileHandle | null;
  originalLastModified: number;
  originalSize: number;
  tabShellEl: HTMLElement;
  tabBtnEl: HTMLButtonElement;
  dirtyMarkEl: HTMLElement;
  closeBtnEl: HTMLButtonElement;
  viewerEl: HTMLElement;
  editorContainer: HTMLElement;
  editor: DocumentEditorHandle | null;
  closing: boolean;
}

interface FilePickerOptions {
  multiple?: boolean;
  suggestedName?: string;
  types?: Array<{ description: string; accept: Record<string, string[]> }>;
}

interface FilePickerWindow extends Window {
  showSaveFilePicker?: (options?: FilePickerOptions) => Promise<LocalFileHandle>;
}

interface PdfScrollAnchor {
  page: string;
  top: number;
  left: number;
  xRatio?: number;
  yRatio?: number;
  screenX?: number;
  screenY?: number;
}


/**
 * Mount the PDF workspace (tab bar + viewer area) into `container`.
 * Returns a PdfWorkspaceHandle to control it from outside.
 */
export function mountPdfWorkspace(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  tabBarAction?: HTMLElement,
  workspaceId = "default",
): PdfWorkspaceHandle {
  /* ------------------------------------------------------------------ */
  /* Root layout                                                          */
  /* ------------------------------------------------------------------ */
  const root = document.createElement("div");
  root.className = "slp-pdf-workspace lh-root";
  container.appendChild(root);


  /* ------------------------------------------------------------------ */
  /* Tab bar                                                              */
  /* ------------------------------------------------------------------ */
  const tabBar = document.createElement("div");
  tabBar.className = "slp-pdf-tabbar";
  root.appendChild(tabBar);

  const tabList = document.createElement("div");
  tabList.className = "slp-pdf-tablist";
  tabList.setAttribute("role", "tablist");
  tabBar.appendChild(tabList);

  function syncTabLayout(): void {
    const count = tabList.childElementCount;
    if (count === 0) {
      tabList.style.removeProperty("--slp-pdf-tab-width");
      tabList.style.removeProperty("--slp-pdf-tab-gap");
      tabList.style.removeProperty("--slp-pdf-tab-overlap");
    } else {
      const activeIndex = [...tabList.children].findIndex((item) => item.classList.contains("slp-pdf-tab-item--active"));
      const { paddingLeft, paddingRight } = getComputedStyle(tabList);
      const contentWidth = tabList.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      const layout = calculateTabLayout(contentWidth, count, activeIndex);
      tabList.style.setProperty("--slp-pdf-tab-width", `${layout.width}px`);
      tabList.style.setProperty("--slp-pdf-tab-gap", `${layout.gap}px`);
      tabList.style.setProperty("--slp-pdf-tab-overlap", `${-layout.overlap}px`);
    }
    syncTabOverflow();
  }
  function syncTabOverflow(): void {
    for (const el of [tabBar, tabList]) el.classList.toggle("is-overflowing", el.scrollWidth > el.clientWidth);
  }
  // Tab width, margin and gap are transitioned, so the measurement above can be stale.
  tabList.addEventListener("transitionend", syncTabOverflow, { signal });
  const tabLayoutObserver = new ResizeObserver(syncTabLayout);
  tabLayoutObserver.observe(tabBar);
  tabLayoutObserver.observe(tabList);

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "slp-pdf-open-btn lh-no-drag";
  openBtn.setAttribute("aria-label", "Apri file");
  openBtn.title = "Apri file";
  openBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`;
  tabBar.appendChild(openBtn);
  if (tabBarAction) tabBar.appendChild(tabBarAction);

  /* Toolbar: page nav + zoom + search */
  const toolbar = document.createElement("div");
  toolbar.className = "slp-pdf-toolbar";
  root.appendChild(toolbar);

  const textToolbar = document.createElement("div");
  textToolbar.className = "slp-pdf-toolbar slp-text-toolbar";
  textToolbar.hidden = true;
  const textToolbarLabel = document.createElement("span");
  textToolbarLabel.className = "slp-text-toolbar-label";
  textToolbarLabel.textContent = "File di testo · UTF-8";
  const textFullscreenBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/></svg>',
    "Apri file a tutto schermo",
  );
  const textToolbarActions = document.createElement("div");
  textToolbarActions.className = "slp-text-toolbar-actions";
  const saveTextBtn = document.createElement("button");
  saveTextBtn.type = "button";
  saveTextBtn.className = "slp-pdf-tb-btn slp-text-save lh-no-drag";
  saveTextBtn.textContent = "Salva";
  textToolbarActions.append(textFullscreenBtn, saveTextBtn);
  textToolbar.append(textToolbarLabel, textToolbarActions);
  root.appendChild(textToolbar);

  const fileNotice = document.createElement("div");
  fileNotice.className = "slp-document-notice";
  fileNotice.setAttribute("role", "status");
  fileNotice.setAttribute("aria-live", "polite");
  fileNotice.hidden = true;
  const fileNoticeMessage = document.createElement("span");
  fileNoticeMessage.className = "slp-document-notice-message";
  const dismissNoticeHost = document.createElement("span");
  dismissNoticeHost.className = "slp-document-notice-dismiss lh-no-drag";
  fileNotice.append(fileNoticeMessage, dismissNoticeHost);
  root.appendChild(fileNotice);
  const dismissNoticeHandle = ctx.ui.mountButton(dismissNoticeHost, {
    label: "Chiudi avviso",
    icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg>',
    iconOnly: true,
    variant: "ghost",
    size: "icon-xs",
    title: "Chiudi avviso",
    onClick: () => setFileNotice(""),
  }, { signal });

  /* Page navigation */
  const prevBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
    "Pagina precedente",
  );
  const pageInput = document.createElement("input");
  pageInput.type = "number";
  pageInput.className = "slp-pdf-page-input lh-no-drag";
  pageInput.min = "1";
  pageInput.setAttribute("aria-label", "Numero pagina");
  const ofLabel = document.createElement("span");
  ofLabel.className = "slp-pdf-of-label";
  ofLabel.textContent = "/ —";
  const nextBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
    "Pagina successiva",
  );

  /* Zoom */
  const zoomOutBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4m-8-5h6"/></svg>',
    "Riduci zoom",
  );
  const zoomSelect = document.createElement("select");
  zoomSelect.className = "slp-pdf-zoom-select lh-no-drag";
  zoomSelect.setAttribute("aria-label", "Zoom");
  for (const { label, value } of ZOOM_PRESETS) {
    const opt = document.createElement("option");
    opt.value = String(value);
    opt.textContent = label;
    zoomSelect.appendChild(opt);
  }
  const zoomInBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4m-8-5h6m-3-3v6"/></svg>',
    "Aumenta zoom",
  );
  const fitWidthBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M4 17h16M8 4 4 7l4 3m8 4 4 3-4 3"/></svg>',
    "Adatta larghezza",
  );
  const fullscreenBtn = makeTbBtn(
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/></svg>',
    "Apri PDF a tutto schermo",
  );
  fullscreenBtn.setAttribute("aria-disabled", "true");

  /* Search */
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = "Cerca nel PDF…";
  searchInput.className = "slp-pdf-search lh-no-drag";
  searchInput.setAttribute("aria-label", "Cerca testo nel PDF");

  for (const el of [prevBtn, pageInput, ofLabel, nextBtn, zoomOutBtn, zoomSelect, zoomInBtn, fitWidthBtn, fullscreenBtn, searchInput]) {
    toolbar.appendChild(el);
  }
  const fullscreenPortal = mountFullscreenPortal(root, "slp-pdf-fullscreen", signal, (isFullscreen) => {
    const exitIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v5H3m13-5v5h5M3 16h5v5m13-5h-5v5"/></svg>';
    const enterIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/></svg>';
    const title = isFullscreen ? "Esci da tutto schermo" : "Apri tutto a schermo intero";
    for (const button of [fullscreenBtn, textFullscreenBtn]) {
      button.title = title;
      button.setAttribute("aria-label", title);
      button.setAttribute("aria-pressed", String(isFullscreen));
      swapIcon(button, isFullscreen ? exitIcon : enterIcon);
    }
  });
  const toggleFullscreen = () => fullscreenPortal.setFullscreen(!fullscreenPortal.isFullscreen());
  fullscreenBtn.addEventListener("click", () => {
    if (fullscreenBtn.getAttribute("aria-disabled") === "true") return;
    toggleFullscreen();
  }, { signal });
  textFullscreenBtn.addEventListener("click", toggleFullscreen, { signal });

  /* ------------------------------------------------------------------ */
  /* Viewer area                                                          */
  /* ------------------------------------------------------------------ */
  const viewerArea = document.createElement("div");
  viewerArea.className = "slp-pdf-viewer-area";
  root.appendChild(viewerArea);

  /* Empty state */
  const emptyState = document.createElement("div");
  emptyState.className = "slp-pdf-empty";
  emptyState.innerHTML = `
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
    </svg>
    <span>Nessun file aperto</span>
    <span class="slp-pdf-empty-hint">Apri un PDF o un file di testo per iniziare</span>
  `;
  viewerArea.appendChild(emptyState);

  /* ------------------------------------------------------------------ */
  /* State                                                                */
  /* ------------------------------------------------------------------ */
  const tabs = new Map<PdfTabId, LiveTab>();
  const textTabs = new Map<PdfTabId, LocalTextTab>();
  const tabOrder: PdfTabId[] = [];
  let activeTabId: PdfTabId | null = null;
  let activeTextTabId: PdfTabId | null = null;
  let pinchZoomTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingRestore: PdfTabMeta[] = [];
  let restoreActiveName: string | null = null;
  let rememberOpenPdfs = false;
  const cachedPdfIds = new Set<PdfTabId>();
  let persistenceQueue: Promise<void> = Promise.resolve();
  const pendingCacheWrites = new Set<Promise<void>>();
  const listeners = new Set<(e: PdfWorkspaceEvent) => void>();
  const protectUnsavedFiles = (event: BeforeUnloadEvent) => {
    if (![...textTabs.values()].some((tab) => tab.dirty)) return;
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", protectUnsavedFiles);

  /* Hidden file input */
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "application/pdf,.pdf,.txt,.md,.markdown,.mdx,.json,.yaml,.yml,.toml,.ini,.csv,.log,.xml,.html,.htm,.css,.js,.mjs,.cjs,.ts,.tsx,.jsx,.py,.sh,.bash,.zsh,.sql,.conf,.properties,.env,.gitignore,.dockerignore,.editorconfig,.npmrc";
  fileInput.multiple = true;
  fileInput.style.display = "none";
  root.appendChild(fileInput);

  /* ------------------------------------------------------------------ */
  /* Event helpers                                                        */
  /* ------------------------------------------------------------------ */
  function emit(event: PdfWorkspaceEvent) {
    for (const l of listeners) {
      try { l(event); } catch { /* ignore listener errors */ }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Tab management                                                       */
  /* ------------------------------------------------------------------ */
  function activateTab(id: PdfTabId) {
    if (activeTabId === id) return;
    if (activeTabId) {
      const previous = tabs.get(activeTabId);
      if (previous) {
        previous.tabBtnEl.classList.remove("slp-pdf-tab--active");
        previous.tabShellEl.classList.remove("slp-pdf-tab-item--active");
        previous.tabBtnEl.setAttribute("aria-selected", "false");
        previous.viewerEl.hidden = true;
      }
    }
    if (activeTextTabId) {
      const previousText = textTabs.get(activeTextTabId);
      previousText?.tabBtnEl.classList.remove("slp-pdf-tab--active");
      previousText?.tabShellEl.classList.remove("slp-pdf-tab-item--active");
      previousText?.tabBtnEl.setAttribute("aria-selected", "false");
      if (previousText) previousText.viewerEl.hidden = true;
      activeTextTabId = null;
    }

    activeTabId = id;
    const tab = tabs.get(id);
    if (!tab) return;

    tab.tabBtnEl.classList.add("slp-pdf-tab--active");
    tab.tabShellEl.classList.add("slp-pdf-tab-item--active");
    tab.tabBtnEl.setAttribute("aria-selected", "true");
    syncTabLayout();
    tab.tabShellEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    tab.viewerEl.hidden = false;
    emptyState.hidden = true;
    toolbar.hidden = false;
    textToolbar.hidden = true;

    syncToolbar(tab);
    emit({ type: "tab-activated", tabId: id });
  }

  function activateTextTab(id: PdfTabId): void {
    if (activeTextTabId === id) return;
    if (activeTabId) {
      const previous = tabs.get(activeTabId);
      previous?.tabBtnEl.classList.remove("slp-pdf-tab--active");
      previous?.tabShellEl.classList.remove("slp-pdf-tab-item--active");
      previous?.tabBtnEl.setAttribute("aria-selected", "false");
      if (previous) previous.viewerEl.hidden = true;
      activeTabId = null;
    }
    if (activeTextTabId) {
      const previous = textTabs.get(activeTextTabId);
      previous?.tabBtnEl.classList.remove("slp-pdf-tab--active");
      previous?.tabShellEl.classList.remove("slp-pdf-tab-item--active");
      previous?.tabBtnEl.setAttribute("aria-selected", "false");
      if (previous) previous.viewerEl.hidden = true;
    }

    activeTextTabId = id;
    const tab = textTabs.get(id);
    if (!tab) return;
    tab.tabBtnEl.classList.add("slp-pdf-tab--active");
    tab.tabShellEl.classList.add("slp-pdf-tab-item--active");
    tab.tabBtnEl.setAttribute("aria-selected", "true");
    syncTabLayout();
    tab.tabShellEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    tab.viewerEl.hidden = false;
    emptyState.hidden = true;
    toolbar.hidden = true;
    textToolbar.hidden = false;
    syncTextToolbar(tab);
    emit({ type: "tab-activated", tabId: id });
  }

  function activateLastOpenTab(): void {
    const last = tabOrder.at(-1);
    if (!last) {
      activeTabId = null;
      activeTextTabId = null;
      emptyState.hidden = false;
      toolbar.hidden = false;
      textToolbar.hidden = true;
      syncToolbarEmpty();
      return;
    }
    if (tabs.has(last)) activateTab(last);
    else activateTextTab(last);
  }

  function closeTab(id: PdfTabId, deleteFromCache = true) {
    const tab = tabs.get(id);
    if (!tab) return;

    tab.renderAc.abort();
    tab.renderTask?.cancel();
    tab.doc?.cleanup(); tab.doc = null;
    tab.tabShellEl.remove();
    tab.viewerEl.remove();
    tabs.delete(id);
    cachedPdfIds.delete(id);
    if (deleteFromCache && rememberOpenPdfs) {
      void deleteCachedPdf(ctx, workspaceId, id).catch((error) => {
        setFileNotice(`Impossibile rimuovere ${tab.state.name} dalla cache locale: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    syncTabLayout();
    tabOrder.splice(tabOrder.indexOf(id), 1);
    emit({ type: "tab-closed", tabId: id });

    if (activeTabId === id) {
      if (restoreActiveName === tab.state.name) restoreActiveName = null;
      activeTabId = null;
      activateLastOpenTab();
    }
  }

  async function closeTextTab(id: PdfTabId, discard = false): Promise<void> {
    const tab = textTabs.get(id);
    if (!tab || tab.closing) return;
    if (tab.dirty && !discard) {
      tab.closing = true;
      const confirmed = await confirmAction(
        ctx,
        signal,
        "Modifiche non salvate",
        `Chiudere ${tab.name} senza salvare le modifiche?`,
        "Scarta e chiudi",
        true,
      );
      tab.closing = false;
      if (!confirmed || textTabs.get(id) !== tab) return;
      removeTextTab(tab);
      return;
    }
    removeTextTab(tab);
  }

  function removeTextTab(tab: LocalTextTab): void {
    const { id } = tab;
    tab.editor?.dispose();
    tab.tabShellEl.remove();
    tab.viewerEl.remove();
    textTabs.delete(id);
    cachedPdfIds.delete(id);
    if (rememberOpenPdfs) {
      void deleteCachedPdf(ctx, workspaceId, id).catch((error) => {
        setFileNotice(`Impossibile rimuovere ${tab.name} dalla cache locale: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    syncTabLayout();
    tabOrder.splice(tabOrder.indexOf(id), 1);
    emit({ type: "tab-closed", tabId: id });
    if (activeTextTabId === id) {
      if (restoreActiveName === tab.name) restoreActiveName = null;
      activeTextTabId = null;
      activateLastOpenTab();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Tab DOM creation                                                     */
  /* ------------------------------------------------------------------ */
  function createTabDOM(id: PdfTabId, name: string): LiveTab {
    /* Tab button */
    const tabShell = document.createElement("div");
    tabShell.className = "slp-pdf-tab-item";
    const tabBtn = document.createElement("button");
    tabBtn.type = "button";
    tabBtn.role = "tab";
    tabBtn.className = "slp-pdf-tab lh-no-drag";
    tabBtn.setAttribute("aria-selected", "false");
    tabBtn.setAttribute("aria-controls", `slp-pdf-panel-${id}`);
    tabBtn.title = name;
    const tabLabel = document.createElement("span");
    tabLabel.className = "slp-pdf-tab-label";
    tabLabel.textContent = truncateName(name, 22);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "slp-pdf-tab-close lh-no-drag";
    closeBtn.setAttribute("aria-label", `Chiudi ${name}`);
    closeBtn.textContent = "×";
    tabBtn.appendChild(tabLabel);
    tabShell.append(tabBtn, closeBtn);
    tabList.appendChild(tabShell);

    syncTabLayout();
    tabBtn.addEventListener("click", () => activateTab(id));
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(id);
    });

    /* Viewer panel */
    const viewerEl = document.createElement("div");
    viewerEl.className = "slp-pdf-panel";
    viewerEl.id = `slp-pdf-panel-${id}`;
    viewerEl.setAttribute("role", "tabpanel");
    viewerEl.hidden = true;

    const loadingEl = document.createElement("div");
    loadingEl.className = "slp-pdf-loading";
    loadingEl.textContent = "Caricamento…";
    viewerEl.appendChild(loadingEl);

    const canvasArea = document.createElement("div");
    canvasArea.className = "slp-pdf-canvas-area";
    canvasArea.hidden = true;
    viewerEl.appendChild(canvasArea);

    const noTextEl = document.createElement("div");
    noTextEl.className = "slp-pdf-no-text";
    noTextEl.hidden = true;
    noTextEl.textContent = "Questo PDF è una scansione senza testo estraibile. Il contenuto è visibile ma non può essere inviato all'assistente AI.";
    viewerEl.appendChild(noTextEl);

    viewerArea.appendChild(viewerEl);

    const state = createTabState(id, name);
    const live: LiveTab = {
      state,
      doc: null,
      viewerEl,
      canvasArea,
      renderAc: new AbortController(),
      renderTask: null,
      isRendering: false,
      rerenderAfterInitial: false,
      tabShellEl: tabShell,
      tabBtnEl: tabBtn,
      closeBtnEl: closeBtn,
    };

    // Intersection observer to track visible pages
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageNum = Number((entry.target as HTMLElement).dataset.page);
          if (isNaN(pageNum)) continue;
          if (entry.isIntersecting) {
            state.visiblePages.add(pageNum);
          } else {
            state.visiblePages.delete(pageNum);
          }
        }
        emit({ type: "visible-pages-changed", tabId: state.id });
      },
      { root: canvasArea, threshold: 0.1 }
    );
    live.renderAc.signal.addEventListener("abort", () => io.disconnect());

    return live;
  }

  function createTextTab(
    file: File,
    value: string,
    handle: LocalFileHandle | null,
    id: PdfTabId = newTabId(),
    savedValue = value,
  ): LocalTextTab {
    const tabShell = document.createElement("div");
    tabShell.className = "slp-pdf-tab-item";
    const tabBtn = document.createElement("button");
    tabBtn.type = "button";
    tabBtn.role = "tab";
    tabBtn.className = "slp-pdf-tab slp-text-tab lh-no-drag";
    tabBtn.setAttribute("aria-selected", "false");
    tabBtn.setAttribute("aria-controls", `slp-pdf-panel-${id}`);
    tabBtn.title = file.name;

    const tabLabel = document.createElement("span");
    tabLabel.className = "slp-pdf-tab-label";
    tabLabel.textContent = truncateName(file.name, 22);
    const dirtyMark = document.createElement("span");
    dirtyMark.className = "slp-text-tab-dirty";
    dirtyMark.setAttribute("aria-label", "Modifiche non salvate");
    dirtyMark.hidden = true;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "slp-pdf-tab-close lh-no-drag";
    closeBtn.setAttribute("aria-label", `Chiudi ${file.name}`);
    closeBtn.textContent = "×";
    tabBtn.append(tabLabel, dirtyMark);
    tabShell.append(tabBtn, closeBtn);
    tabList.appendChild(tabShell);
    syncTabLayout();

    const viewerEl = document.createElement("div");
    viewerEl.className = "slp-pdf-panel slp-text-panel";
    viewerEl.id = `slp-pdf-panel-${id}`;
    viewerEl.setAttribute("role", "tabpanel");
    viewerEl.hidden = true;
    const editorContainer = document.createElement("div");
    editorContainer.className = "slp-text-editor";
    viewerEl.appendChild(editorContainer);
    viewerArea.appendChild(viewerEl);

    const isDirty = value !== savedValue;
    if (isDirty) {
      dirtyMark.hidden = false;
      tabBtn.title = `${file.name} · modifiche non salvate`;
    }

    const tab: LocalTextTab = {
      id,
      name: file.name,
      value,
      savedValue,
      dirty: isDirty,
      saving: false,
      handle,
      originalLastModified: file.lastModified,
      originalSize: file.size,
      tabShellEl: tabShell,
      tabBtnEl: tabBtn,
      dirtyMarkEl: dirtyMark,
      closeBtnEl: closeBtn,
      viewerEl,
      editorContainer,
      editor: null,
      closing: false,
    };
    tabBtn.addEventListener("click", () => activateTextTab(id));
    closeBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      void closeTextTab(id);
    });
    tab.editor = mountDocumentEditor(
      editorContainer,
      file.name,
      value,
      (nextValue) => {
        tab.value = nextValue;
        tab.dirty = nextValue !== tab.savedValue;
        tab.dirtyMarkEl.hidden = !tab.dirty;
        tab.tabBtnEl.title = nextValue === tab.savedValue
          ? tab.name
          : `${tab.name} · modifiche non salvate`;
        if (rememberOpenPdfs) {
          if (tab.dirty) setCachedTextDraft(workspaceId, tab.id, { value: nextValue, savedValue: tab.savedValue });
          else deleteCachedTextDraft(workspaceId, tab.id);
        }
        syncTextToolbar(tab);
      },
      () => { void saveTextTab(tab); },
    );

    textTabs.set(id, tab);
    tabOrder.push(id);
    activateTextTab(id);
    return tab;
  }

  function syncTextToolbar(tab: LocalTextTab): void {
    textToolbarLabel.textContent = tab.dirty
      ? `${tab.name} · modifiche non salvate`
      : `${tab.name} · UTF-8`;
    saveTextBtn.disabled = !tab.dirty || tab.saving;
    tab.closeBtnEl.disabled = tab.saving;
  }

  function setFileNotice(message: string): void {
    fileNoticeMessage.textContent = message;
    fileNotice.hidden = message.length === 0;
  }

  function cachePdfBytes(id: PdfTabId, name: string, bytes: ArrayBuffer): Promise<void> {
    if (!rememberOpenPdfs) return Promise.resolve();
    const operation = saveCachedPdf(ctx, workspaceId, { id, bytes }).then(() => {
      cachedPdfIds.add(id);
    }).catch((error) => {
      cachedPdfIds.delete(id);
      setFileNotice(`${name} aperto, ma non salvato nella cache locale: ${error instanceof Error ? error.message : String(error)}`);
    });
    pendingCacheWrites.add(operation);
    void operation.finally(() => pendingCacheWrites.delete(operation));
    return operation;
  }

  function setPersistenceEnabled(enabled: boolean): Promise<void> {
    persistenceQueue = persistenceQueue.catch(() => undefined).then(async () => {
      if (rememberOpenPdfs === enabled && enabled) return;
      rememberOpenPdfs = enabled;
      if (!enabled) {
        await Promise.all(pendingCacheWrites);
        try {
          await clearCachedPdfs(ctx);
          cachedPdfIds.clear();
          setFileNotice("");
        } catch (error) {
          setFileNotice(`Impossibile eliminare la cache locale dei file: ${error instanceof Error ? error.message : String(error)}`);
        }
        return;
      }
      for (const tab of tabs.values()) {
        if (!tab.doc) continue;
        try {
          const data = new Uint8Array(await tab.doc.getData());
          await cachePdfBytes(tab.state.id, tab.state.name, data.buffer);
        } catch (error) {
          setFileNotice(`Impossibile salvare ${tab.state.name} nella cache locale: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      for (const tab of textTabs.values()) {
        try {
          const bytes = new TextEncoder().encode(tab.savedValue);
          await cachePdfBytes(tab.id, tab.name, bytes.buffer);
        } catch (error) {
          setFileNotice(`Impossibile salvare ${tab.name} nella cache locale: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
    return persistenceQueue;
  }

  async function saveTextTab(tab: LocalTextTab): Promise<void> {
    if (!tab.dirty || tab.saving || textTabs.get(tab.id) !== tab) return;
    tab.saving = true;
    syncTextToolbar(tab);
    const content = tab.value;
    let target = tab.handle;
    const pickerWindow = window as FilePickerWindow;

    try {
      if (target) {
        let permission = await target.queryPermission?.({ mode: "readwrite" });
        if (permission !== "granted") {
          permission = await target.requestPermission?.({ mode: "readwrite" });
        }
        if (permission && permission !== "granted") target = null;
      }

      if (!target && pickerWindow.showSaveFilePicker) {
        target = await pickerWindow.showSaveFilePicker({ suggestedName: tab.name });
      }

      if (!target) {
        downloadTextCopy(tab);
        setFileNotice(`Copia di ${tab.name} scaricata. L'originale non è stato modificato.`);
        return;
      }

      const targetsOriginal = target === tab.handle
        || (tab.handle !== null && Boolean(await target.isSameEntry?.(tab.handle)));
      if (targetsOriginal) {
        const currentFile = await target.getFile();
        const changedOutside = currentFile.lastModified !== tab.originalLastModified
          || currentFile.size !== tab.originalSize;
        if (changedOutside && !await confirmAction(
          ctx,
          signal,
          "File modificato fuori da SHELLDESK",
          `${tab.name} è cambiato dopo l'apertura. Vuoi sovrascrivere le modifiche esterne?`,
          "Sovrascrivi",
          true,
        )) return;
      }

      const writable = await target.createWritable();
      try {
        await writable.write(content);
        await writable.close();
      } catch (error) {
        await writable.abort?.();
        throw error;
      }

      tab.handle = target;
      tab.savedValue = content;
      tab.dirty = tab.value !== content;
      const savedFile = await target.getFile();
      tab.originalLastModified = savedFile.lastModified;
      tab.originalSize = savedFile.size;
      tab.dirtyMarkEl.hidden = !tab.dirty;
      tab.tabBtnEl.title = tab.dirty ? `${tab.name} · modifiche non salvate` : tab.name;
      setFileNotice(tab.dirty ? `${tab.name}: restano modifiche non salvate.` : `${tab.name} salvato.`);
      if (rememberOpenPdfs) {
        const bytes = new TextEncoder().encode(tab.savedValue);
        void cachePdfBytes(tab.id, tab.name, bytes.buffer);
        if (!tab.dirty) deleteCachedTextDraft(workspaceId, tab.id);
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (error instanceof Error && (error.name === "SecurityError" || error.name === "NotAllowedError")) {
        downloadTextCopy(tab);
        setFileNotice(`Copia di ${tab.name} scaricata. L'originale non è stato modificato.`);
        return;
      }
      setFileNotice(`Salvataggio non riuscito: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      tab.saving = false;
      syncTextToolbar(tab);
    }
  }

  function downloadTextCopy(tab: LocalTextTab): void {
    const url = URL.createObjectURL(new Blob([tab.value], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = tab.name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  /* ------------------------------------------------------------------ */
  /* PDF.js rendering                                                     */
  /* ------------------------------------------------------------------ */
  function enqueuePageRender(
    live: LiveTab,
    wrapper: HTMLElement,
    pageNumber: number,
    signal: AbortSignal,
    noTextEl?: HTMLElement | null,
  ): Promise<void> {
    const targetZoom = live.state.zoom;
    if (signal.aborted || wrapper.dataset.renderedZoom === String(targetZoom)) {
      return Promise.resolve();
    }
    const task = async () => {
      if (signal.aborted || !live.doc || wrapper.dataset.renderedZoom === String(live.state.zoom)) return;
      const renderZoom = live.state.zoom;
      let page: PDFPageProxy | null = null;
      try {
        page = await live.doc.getPage(pageNumber);
        if (signal.aborted) return;

        const viewport = page.getViewport({ scale: renderZoom });
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = document.createElement("canvas");
        canvas.className = "slp-pdf-canvas";
        canvas.width = Math.ceil(viewport.width * outputScale);
        canvas.height = Math.ceil(viewport.height * outputScale);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        wrapper.style.width = `${viewport.width}px`;
        wrapper.style.height = `${viewport.height}px`;
        wrapper.dataset.baseWidth = String(viewport.width);
        wrapper.dataset.baseHeight = String(viewport.height);
        wrapper.dataset.baseZoom = String(renderZoom);

        const renderTask = page.render({
          canvasContext: canvas.getContext("2d")!,
          viewport,
          canvas,
          transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
        });
        live.renderTask = renderTask;
        await renderTask.promise;
        live.renderTask = null;
        if (signal.aborted) return;

        const existingCanvas = wrapper.querySelector("canvas");
        if (existingCanvas) existingCanvas.replaceWith(canvas);
        else wrapper.appendChild(canvas);
        wrapper.dataset.renderedZoom = String(renderZoom);
        previewPageZoom(live, wrapper);

        if (!live.state.pageTexts.has(pageNumber)) {
          try {
            const content: TextContent = await page.getTextContent();
            const text = content.items
              .filter((item): item is { str: string; dir: string; transform: number[]; width: number; height: number; fontName: string; hasEOL: boolean } => "str" in item)
              .map((item) => item.str)
              .join(" ")
              .trim();
            live.state.pageTexts.set(pageNumber, text);
            if (text.length > 0) live.state.hasText = true;
          } catch {
            live.state.pageTexts.set(pageNumber, "");
          }
        } else if ((live.state.pageTexts.get(pageNumber)?.length ?? 0) > 0) {
          live.state.hasText = true;
        }
        if (noTextEl) {
          noTextEl.hidden = live.state.hasText === true || live.state.pageTexts.size === 0;
        }
      } catch (err: unknown) {
        if (signal.aborted || (err as { name?: string })?.name === "RenderingCancelledException") return;
        if (!wrapper.querySelector(".slp-pdf-page-error")) {
          const errEl = document.createElement("div");
          errEl.className = "slp-pdf-page-error";
          errEl.textContent = `Errore pagina ${pageNumber}`;
          wrapper.appendChild(errEl);
        }
      } finally {
        page?.cleanup();
        live.renderTask = null;
      }
    };

    const next = (live.renderQueue ?? Promise.resolve()).then(task, task);
    live.renderQueue = next;
    return next;
  }

  function observeLazyPages(live: LiveTab, signal: AbortSignal, noTextEl?: HTMLElement | null): void {
    const observer = new IntersectionObserver(
      (entries) => {
        if (signal.aborted) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const wrapper = entry.target as HTMLElement;
          const pageNumber = Number(wrapper.dataset.page);
          if (!Number.isInteger(pageNumber)) continue;
          if (wrapper.dataset.renderedZoom !== String(live.state.zoom)) {
            void enqueuePageRender(live, wrapper, pageNumber, signal, noTextEl);
          }
        }
      },
      { root: live.canvasArea, rootMargin: "600px 0px", threshold: 0 }
    );
    for (const wrapper of live.canvasArea.querySelectorAll<HTMLElement>(".slp-pdf-page-wrapper")) {
      observer.observe(wrapper);
    }
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  async function renderAllPages(live: LiveTab) {
    const { doc, state, canvasArea, viewerEl, renderAc } = live;
    if (!doc) return;
    const signal = renderAc.signal;
    const renderZoom = state.zoom;
    live.isRendering = true;

    canvasArea.innerHTML = "";
    canvasArea.hidden = false;

    const noTextEl = viewerEl.querySelector(".slp-pdf-no-text") as HTMLElement;
    const loadingEl = viewerEl.querySelector(".slp-pdf-loading") as HTMLElement;
    loadingEl.hidden = true;

    const total = state.totalPages ?? 1;
    const initialPage = clampPage(state.currentPage, total);
    let defaultWidth = 612 * renderZoom;
    let defaultHeight = 792 * renderZoom;
    try {
      const samplePage = await doc.getPage(initialPage);
      if (signal.aborted) { samplePage.cleanup(); return; }
      const sampleViewport = samplePage.getViewport({ scale: renderZoom });
      defaultWidth = sampleViewport.width;
      defaultHeight = sampleViewport.height;
      samplePage.cleanup();
    } catch {
      /* fallback to letter dimensions */
    }

    const wrappers: HTMLElement[] = [];
    for (let p = 1; p <= total; p++) {
      if (signal.aborted) return;
      const pageWrapper = document.createElement("div");
      pageWrapper.className = "slp-pdf-page-wrapper";
      pageWrapper.dataset.page = String(p);
      pageWrapper.style.width = `${defaultWidth}px`;
      pageWrapper.style.height = `${defaultHeight}px`;
      pageWrapper.dataset.baseWidth = String(defaultWidth);
      pageWrapper.dataset.baseHeight = String(defaultHeight);
      pageWrapper.dataset.baseZoom = String(renderZoom);
      canvasArea.appendChild(pageWrapper);
      wrappers.push(pageWrapper);
    }

    const eagerPages = [initialPage, initialPage - 1, initialPage + 1]
      .filter((p, idx, arr) => p >= 1 && p <= total && arr.indexOf(p) === idx);
    for (const p of eagerPages) {
      if (signal.aborted) return;
      await enqueuePageRender(live, wrappers[p - 1]!, p, signal, noTextEl);
    }

    if (!signal.aborted) {
      observeLazyPages(live, signal, noTextEl);
      if (state.hasText === null) state.hasText = false;
      if (!state.hasText && noTextEl && state.pageTexts.size > 0) noTextEl.hidden = false;
    }
    live.isRendering = false;
    if (live.rerenderAfterInitial && !signal.aborted) {
      live.rerenderAfterInitial = false;
      void rerenderPage(live);
    }
  }

  async function rerenderPage(live: LiveTab) {
    if (live.isRendering) {
      live.rerenderAfterInitial = true;
      return;
    }
    const { doc, state } = live;
    if (!doc) return;

    live.renderAc.abort();
    live.renderTask?.cancel();
    live.renderAc = new AbortController();
    live.renderQueue = Promise.resolve();
    const signal = live.renderAc.signal;
    const noTextEl = live.viewerEl.querySelector(".slp-pdf-no-text") as HTMLElement | null;
    const wrappers = [...live.canvasArea.querySelectorAll<HTMLElement>(".slp-pdf-page-wrapper")];
    for (const wrapper of wrappers) {
      delete wrapper.dataset.renderedZoom;
      previewPageZoom(live, wrapper);
    }

    const total = state.totalPages ?? wrappers.length;
    const current = clampPage(state.currentPage, total);
    const eagerPages = [current, current - 1, current + 1]
      .filter((p, idx, arr) => p >= 1 && p <= wrappers.length && arr.indexOf(p) === idx);
    for (const p of eagerPages) {
      if (signal.aborted) return;
      await enqueuePageRender(live, wrappers[p - 1]!, p, signal, noTextEl);
    }
    if (!signal.aborted) {
      observeLazyPages(live, signal, noTextEl);
    }
  }

  async function scrollToPage(live: LiveTab, page: number) {
    const wrapper = live.canvasArea.querySelector<HTMLElement>(`[data-page="${page}"]`);
    if (wrapper) {
      wrapper.scrollIntoView({ block: "start" });
    }
  }

  /* ------------------------------------------------------------------ */
  /* File loading                                                         */
  /* ------------------------------------------------------------------ */
  async function loadFile(file: File, fileHandle: LocalFileHandle | null = null): Promise<void> {
    const kind = classifyLocalFile(file.name, file.type);
    if (kind === "unsupported") {
      setFileNotice(`${file.name}: formato non supportato.`);
      return;
    }
    setFileNotice("");
    if (!canOpenDocument(tabs.size + textTabs.size)) {
      setFileNotice(`Puoi tenere aperte al massimo ${MAX_DOCUMENT_TABS} schede.`);
      return;
    }
    if (kind === "text") {
      try {
        await loadTextFile(file, fileHandle);
      } catch (error) {
        setFileNotice(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    await loadPdfFile(file);
  }

  async function loadTextFile(
    file: File,
    fileHandle: LocalFileHandle | null = null,
    restoredMeta?: PdfTabMeta,
    cacheBytes = true,
  ): Promise<void> {
    if (file.size > MAX_TEXT_FILE_BYTES) {
      setFileNotice(`${file.name}: il file supera il limite di 2 MiB.`);
      return;
    }
    const buffer = await file.arrayBuffer();
    if (signal.aborted) return;
    const value = decodeTextFile(buffer);
    const savedIndex = restoredMeta ? -1 : pendingRestore.findIndex((meta) => meta.name === file.name);
    const savedMeta = restoredMeta ?? (savedIndex >= 0 ? pendingRestore.splice(savedIndex, 1)[0] : undefined);
    if (restoredMeta) pendingRestore = pendingRestore.filter((meta) => meta.id !== restoredMeta.id);
    const id = savedMeta?.id ?? newTabId();
    const draft = restoredMeta ? getCachedTextDraft(workspaceId, id) : undefined;
    const tab = createTextTab(file, draft?.value ?? value, fileHandle, id, draft?.savedValue ?? value);
    setFileNotice("");
    if (cacheBytes) await cachePdfBytes(tab.id, file.name, buffer);
    if (signal.aborted) return;
    emit({ type: "tab-opened", tabId: tab.id, name: file.name });
    if (savedMeta && restoreActiveName === file.name) activateTextTab(tab.id);
  }

  async function loadPdfFile(
    file: File,
    restoredMeta?: PdfTabMeta,
    cacheBytes = true,
  ): Promise<void> {
    const savedIndex = restoredMeta ? -1 : pendingRestore.findIndex((meta) => meta.name === file.name);
    const savedMeta = restoredMeta ?? (savedIndex >= 0 ? pendingRestore.splice(savedIndex, 1)[0] : undefined);
    if (restoredMeta) pendingRestore = pendingRestore.filter((meta) => meta.id !== restoredMeta.id);
    const id = savedMeta?.id ?? newTabId();
    const live = createTabDOM(id, file.name);
    if (savedMeta) {
      live.state.currentPage = Math.max(1, savedMeta.currentPage);
      live.state.zoom = clampZoom(savedMeta.zoom);
    }
    tabs.set(id, live);
    tabOrder.push(id);
    activateTab(id);
    try {
      const arrayBuffer = await file.arrayBuffer();
      if (live.renderAc.signal.aborted) return;
      const cacheCopy = arrayBuffer.slice(0);
      const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
      const doc = await loadingTask.promise;
      if (live.renderAc.signal.aborted) { doc.cleanup(); return; }

      live.doc = doc;
      live.state.totalPages = doc.numPages;
      live.state.currentPage = clampPage(live.state.currentPage, doc.numPages);
      if (cacheBytes) await cachePdfBytes(id, file.name, cacheCopy);
      if (live.renderAc.signal.aborted) return;
      emit({ type: "tab-opened", tabId: id, name: file.name });

      if (activeTabId === id) syncToolbar(live);

      await renderAllPages(live);
      if (savedMeta && restoreActiveName === file.name) activateTab(id);
      if (activeTabId === id) {
        syncToolbar(live);
        await scrollToPage(live, live.state.currentPage);
      }
    } catch (err) {
      const loadingEl = live.viewerEl.querySelector(".slp-pdf-loading") as HTMLElement;
      loadingEl.textContent = `Errore apertura PDF: ${(err as Error).message ?? err}`;
      if (cacheBytes && rememberOpenPdfs) void deleteCachedPdf(ctx, workspaceId, id).catch(() => undefined);
      if (savedMeta) closeTab(id);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Toolbar sync                                                         */
  /* ------------------------------------------------------------------ */
  function syncToolbar(live: LiveTab) {
    const { state } = live;
    pageInput.value = String(state.currentPage);
    pageInput.max = state.totalPages ? String(state.totalPages) : "1";
    ofLabel.textContent = state.totalPages ? `/ ${state.totalPages}` : "/ —";
    const zVal = String(clampZoom(state.zoom));
    // Preserve pinch zoom values that do not match a toolbar preset.
    zoomSelect.querySelector('option[data-custom-zoom="true"]')?.remove();
    const matchOpt = [...zoomSelect.options].find((o) => o.value === zVal);
    if (matchOpt) {
      zoomSelect.value = matchOpt.value;
    } else {
      const customOpt = document.createElement("option");
      customOpt.value = zVal;
      customOpt.textContent = `${Math.round(state.zoom * 100)}%`;
      customOpt.dataset.customZoom = "true";
      zoomSelect.appendChild(customOpt);
      zoomSelect.value = zVal;
    }
    prevBtn.setAttribute("aria-disabled", String(state.currentPage <= 1));
    nextBtn.setAttribute("aria-disabled", String(!state.totalPages || state.currentPage >= state.totalPages));
    fullscreenBtn.setAttribute("aria-disabled", "false");
  }

  function syncToolbarEmpty() {
    pageInput.value = "1";
    ofLabel.textContent = "/ —";
    prevBtn.setAttribute("aria-disabled", "true");
    nextBtn.setAttribute("aria-disabled", "true");
    fullscreenBtn.setAttribute("aria-disabled", "true");
  }

  function captureScrollAnchor(
    tab: LiveTab,
    pointer?: { x: number; y: number }
  ): PdfScrollAnchor | null {
    const areaRect = tab.canvasArea.getBoundingClientRect();
    const wrappers = [...tab.canvasArea.querySelectorAll<HTMLElement>(".slp-pdf-page-wrapper")];
    const visible = wrappers.filter((item) => {
      const rect = item.getBoundingClientRect();
      return rect.bottom > areaRect.top && rect.top < areaRect.bottom;
    });
    const wrapper = pointer
      ? wrappers.find((item) => {
          const rect = item.getBoundingClientRect();
          return pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;
        }) ?? visible[0]
      : visible[0];
    if (!wrapper?.dataset.page) return null;
    const rect = wrapper.getBoundingClientRect();
    if (pointer) {
      return {
        page: wrapper.dataset.page,
        top: rect.top - areaRect.top,
        left: rect.left - areaRect.left,
        xRatio: Math.max(0, Math.min(1, (pointer.x - rect.left) / rect.width)),
        yRatio: Math.max(0, Math.min(1, (pointer.y - rect.top) / rect.height)),
        screenX: pointer.x - areaRect.left,
        screenY: pointer.y - areaRect.top,
      };
    }
    return { page: wrapper.dataset.page, top: rect.top - areaRect.top, left: rect.left - areaRect.left };
  }

  function restoreScrollAnchor(tab: LiveTab, anchor: PdfScrollAnchor | null): void {
    if (!anchor) return;
    const wrapper = tab.canvasArea.querySelector<HTMLElement>(`.slp-pdf-page-wrapper[data-page="${anchor.page}"]`);
    if (!wrapper) return;
    const areaRect = tab.canvasArea.getBoundingClientRect();
    const rect = wrapper.getBoundingClientRect();
    if (anchor.screenX !== undefined && anchor.screenY !== undefined) {
      const x = rect.left - areaRect.left + (anchor.xRatio ?? 0) * rect.width;
      const y = rect.top - areaRect.top + (anchor.yRatio ?? 0) * rect.height;
      tab.canvasArea.scrollLeft += x - anchor.screenX;
      tab.canvasArea.scrollTop += y - anchor.screenY;
    } else {
      tab.canvasArea.scrollTop += rect.top - areaRect.top - anchor.top;
      tab.canvasArea.scrollLeft += rect.left - areaRect.left - anchor.left;
    }
  }

  function previewPageZoom(tab: LiveTab, wrapper: HTMLElement): void {
    const baseWidth = Number(wrapper.dataset.baseWidth);
    const baseHeight = Number(wrapper.dataset.baseHeight);
    const baseZoom = Number(wrapper.dataset.baseZoom);
    if (!Number.isFinite(baseWidth) || !Number.isFinite(baseHeight) || !Number.isFinite(baseZoom) || baseZoom <= 0) return;
    const scale = tab.state.zoom / baseZoom;
    const width = baseWidth * scale;
    const height = baseHeight * scale;
    wrapper.style.width = `${width}px`;
    wrapper.style.height = `${height}px`;
    const canvas = wrapper.querySelector<HTMLCanvasElement>("canvas");
    if (canvas) {
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
  }

  function previewTabZoom(tab: LiveTab): void {
    for (const wrapper of tab.canvasArea.querySelectorAll<HTMLElement>(".slp-pdf-page-wrapper")) {
      previewPageZoom(tab, wrapper);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Toolbar event handlers                                               */
  /* ------------------------------------------------------------------ */
  openBtn.addEventListener("click", () => { void openLocalFiles(); });
  saveTextBtn.addEventListener("click", () => {
    const tab = activeTextTabId ? textTabs.get(activeTextTabId) : null;
    if (tab) void saveTextTab(tab);
  });

  function openLocalFiles(): void {
    setFileNotice("");
    fileInput.click();
  }

  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    for (const file of files) await loadFile(file);
    activateRestoredActiveTab();
  });

  function activateRestoredActiveTab(): void {
    if (!restoreActiveName) return;
    const restoredPdf = [...tabs.entries()].find(([, tab]) => tab.state.name === restoreActiveName);
    if (restoredPdf) {
      activateTab(restoredPdf[0]);
      return;
    }
    const restoredText = [...textTabs.entries()].find(([, tab]) => tab.name === restoreActiveName);
    if (restoredText) activateTextTab(restoredText[0]);
  }

  prevBtn.addEventListener("click", () => {
    if (prevBtn.getAttribute("aria-disabled") === "true") return;
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab || !tab.state.totalPages) return;
    tab.state.currentPage = clampPage(tab.state.currentPage - 1, tab.state.totalPages);
    syncToolbar(tab);
    scrollToPage(tab, tab.state.currentPage);
    emit({ type: "page-changed", tabId: tab.state.id, page: tab.state.currentPage });
  });

  nextBtn.addEventListener("click", () => {
    if (nextBtn.getAttribute("aria-disabled") === "true") return;
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab || !tab.state.totalPages) return;
    tab.state.currentPage = clampPage(tab.state.currentPage + 1, tab.state.totalPages);
    syncToolbar(tab);
    scrollToPage(tab, tab.state.currentPage);
    emit({ type: "page-changed", tabId: tab.state.id, page: tab.state.currentPage });
  });

  pageInput.addEventListener("change", () => {
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab || !tab.state.totalPages) return;
    const val = parseInt(pageInput.value, 10);
    if (isNaN(val)) return;
    tab.state.currentPage = clampPage(val, tab.state.totalPages);
    syncToolbar(tab);
    scrollToPage(tab, tab.state.currentPage);
    emit({ type: "page-changed", tabId: tab.state.id, page: tab.state.currentPage });
  });

  zoomOutBtn.addEventListener("click", () => {
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab) return;
    const idx = ZOOM_PRESETS.findIndex((z) => z.value >= tab.state.zoom);
    const next = ZOOM_PRESETS[Math.max(0, idx - 1)];
    if (next && next.value !== tab.state.zoom) applyZoom(tab, next.value);
  });

  zoomInBtn.addEventListener("click", () => {
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab) return;
    const idx = ZOOM_PRESETS.findLastIndex((z) => z.value <= tab.state.zoom);
    const next = ZOOM_PRESETS[Math.min(ZOOM_PRESETS.length - 1, idx + 1)];
    if (next && next.value !== tab.state.zoom) applyZoom(tab, next.value);
  });

  zoomSelect.addEventListener("change", () => {
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab) return;
    const val = parseFloat(zoomSelect.value);
    if (!isNaN(val)) applyZoom(tab, val);
  });

  viewerArea.addEventListener("wheel", (event) => {
    if (!event.ctrlKey || !activeTabId) return;
    const tab = tabs.get(activeTabId);
    if (!tab?.doc) return;

    event.preventDefault();
    const anchor = captureScrollAnchor(tab, { x: event.clientX, y: event.clientY });
    tab.state.zoom = clampZoom(tab.state.zoom * Math.exp(-event.deltaY * 0.0045));
    previewTabZoom(tab);
    restoreScrollAnchor(tab, anchor);
    syncToolbar(tab);

    if (pinchZoomTimer) clearTimeout(pinchZoomTimer);
    pinchZoomTimer = setTimeout(() => {
      pinchZoomTimer = null;
      if (tabs.get(tab.state.id) !== tab) return;
      emit({ type: "zoom-changed", tabId: tab.state.id, zoom: tab.state.zoom });
      void rerenderPage(tab);
    }, 120);
  }, { passive: false });

  fitWidthBtn.addEventListener("click", () => {
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (!tab) return;
    // Fit to viewport width
    const areaWidth = viewerArea.clientWidth - 32; // padding
    const firstCanvas = tab.canvasArea.querySelector("canvas");
    if (!firstCanvas || firstCanvas.width === 0) return;
    const scale = areaWidth / (firstCanvas.clientWidth / tab.state.zoom);
    applyZoom(tab, clampZoom(scale));
  });

  /* Simple text search: highlights first match via browser find API if available */
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const term = searchInput.value.trim();
      const wFind = (window as unknown as { find?: (s: string) => void }).find;
      if (term && wFind) wFind(term);
    }
  });

  function applyZoom(tab: LiveTab, zoom: number) {
    const anchor = captureScrollAnchor(tab);
    tab.state.zoom = clampZoom(zoom);
    previewTabZoom(tab);
    restoreScrollAnchor(tab, anchor);
    syncToolbar(tab);
    emit({ type: "zoom-changed", tabId: tab.state.id, zoom: tab.state.zoom });
    void rerenderPage(tab);
  }

  /* ------------------------------------------------------------------ */
  /* Drag-and-drop support                                                */
  /* ------------------------------------------------------------------ */
  root.addEventListener("dragover", (e) => { e.preventDefault(); root.classList.add("slp-pdf-drag-over"); });
  root.addEventListener("dragleave", () => root.classList.remove("slp-pdf-drag-over"));
  root.addEventListener("drop", async (e) => {
    e.preventDefault();
    root.classList.remove("slp-pdf-drag-over");
    const files = Array.from(e.dataTransfer?.files ?? []);
    for (const f of files) await loadFile(f);
    activateRestoredActiveTab();
  });

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                            */
  /* ------------------------------------------------------------------ */
  signal.addEventListener("abort", dispose, { once: true });

  function dispose() {
    signal.removeEventListener("abort", dispose);
    window.removeEventListener("beforeunload", protectUnsavedFiles);
    fullscreenPortal.dispose();
    tabLayoutObserver.disconnect();
    dismissNoticeHandle.dispose();
    if (pinchZoomTimer) clearTimeout(pinchZoomTimer);
    pinchZoomTimer = null;
    for (const id of [...tabs.keys()]) closeTab(id, false);
    for (const tab of [...textTabs.values()]) {
      tab.editor?.dispose();
      tab.tabShellEl.remove();
      tab.viewerEl.remove();
    }
    textTabs.clear();
    tabOrder.length = 0;
    root.remove();
    listeners.clear();
  }

  /* ------------------------------------------------------------------ */
  /* Public handle                                                        */
  /* ------------------------------------------------------------------ */
  const handle: PdfWorkspaceHandle = {
    async openFile(file: File) {
      await loadFile(file);
    },
    goToPage(tabId: string | null, page: number) {
      if (tabId === null) return false;
      const tab = [...tabs.values()].find((candidate) => candidate.state.id === tabId);
      if (!tab || !tab.state.totalPages) return false;
      if (!Number.isInteger(page) || page < 1 || page > tab.state.totalPages) return false;
      activateTab(tab.state.id);
      tab.state.currentPage = page;
      syncToolbar(tab);
      void scrollToPage(tab, tab.state.currentPage);
      emit({ type: "page-changed", tabId: tab.state.id, page: tab.state.currentPage });
      return true;
    },
    closeTab(id: PdfTabId) {
      if (textTabs.has(id)) void closeTextTab(id);
      else closeTab(id);
    },
    getActiveContext(options) {
      const textTab = activeTextTabId ? textTabs.get(activeTextTabId) : null;
      if (textTab) {
        const ctx: ActiveTextContext = {
          kind: "text",
          tabId: textTab.id,
          name: textTab.name,
          content: options?.light ? "" : textTab.editor?.getValue() ?? textTab.value,
          dirty: textTab.dirty,
        };
        return ctx;
      }
      if (!activeTabId) return null;
      const tab = tabs.get(activeTabId);
      if (!tab) return null;
      const { state } = tab;
      const visiblePages = [...state.visiblePages];
      const ctx: ActivePdfContext = {
        kind: "pdf",
        tabId: state.id,
        name: state.name,
        currentPage: state.currentPage,
        totalPages: state.totalPages,
        visiblePages,
        visibleText: buildVisibleText(state),
      };
      return ctx;
    },
    async restoreState(state) {
      const candidates = state.tabs
        .filter((meta) => typeof meta.name === "string" && meta.name.length > 0)
        .map((meta) => ({ ...meta, currentPage: Math.max(1, Math.round(meta.currentPage)), zoom: clampZoom(meta.zoom) }));
      restoreActiveName = state.activeName;
      setFileNotice("");
      if (!rememberOpenPdfs) {
        pendingRestore = [];
        restoreActiveName = null;
        return;
      }

      let cacheReadFailed = false;
      const cached = await Promise.all(candidates.map(async (meta) => {
        try {
          return { meta, document: await getCachedPdf(ctx, workspaceId, meta.id) };
        } catch (error) {
          cacheReadFailed = true;
          setFileNotice(`Ripristino PDF non riuscito: ${error instanceof Error ? error.message : String(error)}`);
          return { meta, document: undefined };
        }
      }));
      if (signal.aborted) return;
      const available = cached.filter((entry) => entry.document);
      const missingNames = cacheReadFailed
        ? []
        : cached.filter((entry) => !entry.document).map(({ meta }) => meta.name);
      for (const { meta } of available) cachedPdfIds.add(meta.id);
      pendingRestore = available.map(({ meta }) => meta);
      if (!available.some(({ meta }) => meta.name === restoreActiveName)) restoreActiveName = null;

      for (const { meta, document: cachedDoc } of available) {
        if (!cachedDoc || tabs.has(meta.id) || textTabs.has(meta.id) || tabs.size + textTabs.size >= MAX_DOCUMENT_TABS) continue;
        try {
          const kind = classifyLocalFile(meta.name);
          if (kind === "text") {
            const file = new File([cachedDoc.bytes], meta.name, { type: "text/plain;charset=utf-8" });
            await loadTextFile(file, null, meta, false);
          } else {
            const file = new File([cachedDoc.bytes], meta.name, { type: "application/pdf" });
            await loadPdfFile(file, meta, false);
          }
        } catch {
          cachedPdfIds.delete(meta.id);
          missingNames.push(meta.name);
        }
        if (signal.aborted) return;
      }
      pendingRestore = [];
      activateRestoredActiveTab();
      if (missingNames.length > 0) {
        setFileNotice(`File non trovati o non accessibili: ${missingNames.join(", ")}. Riaprili dalla posizione originale.`);
      }
    },
    setPersistenceEnabled,
    getSavedState() {
      const opened: PdfTabMeta[] = [];
      for (const id of tabOrder) {
        if (!cachedPdfIds.has(id)) continue;
        const pdfTab = tabs.get(id);
        if (pdfTab) {
          opened.push(tabStateToMeta(pdfTab.state));
          continue;
        }
        const textTab = textTabs.get(id);
        if (textTab) {
          opened.push({ id: textTab.id, name: textTab.name, currentPage: 1, zoom: 1 });
        }
      }
      const openIds = new Set(opened.map((meta) => meta.id));
      const stillPending = pendingRestore.filter((meta) => !openIds.has(meta.id) && cachedPdfIds.has(meta.id));
      const activePdf = activeTabId ? tabs.get(activeTabId) : null;
      const activeText = activeTextTabId ? textTabs.get(activeTextTabId) : null;
      const activeName = activePdf?.state.name ?? activeText?.name ?? restoreActiveName;
      return {
        tabs: rememberOpenPdfs ? [...opened, ...stillPending].slice(0, MAX_DOCUMENT_TABS) : [],
        activeName: rememberOpenPdfs ? activeName : null,
      };
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose,
  };

  return handle;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */
function makeTbBtn(label: string, title: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "slp-pdf-tb-btn lh-no-drag";
  if (label.startsWith("<svg")) btn.innerHTML = label;
  else btn.textContent = label;
  btn.title = title;
  btn.setAttribute("aria-label", title);
  return btn;
}

function truncateName(name: string, max: number): string {
  if (name.length <= max) return name;
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return name.slice(0, max - ext.length - 1) + "…" + ext;
}
