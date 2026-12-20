/**
 * PDF Workspace types — Task 3.
 * Pure TypeScript interfaces; no DOM or PDF.js imports here.
 */

/** Unique stable ID for a PDF tab within this workspace session. */
export type PdfTabId = string & { readonly _brand: "PdfTabId" };

/** State tracked for one open PDF tab. */
export interface PdfTabState {
  readonly id: PdfTabId;
  /** Original file name shown in the tab. */
  readonly name: string;
  /** Total page count once loaded; undefined while loading. */
  totalPages: number | undefined;
  /** Currently visible page (1-based). */
  currentPage: number;
  /** Zoom level as a decimal fraction (1.0 = 100%). */
  zoom: number;
  /** Whether text extraction succeeded; null = not yet attempted. */
  hasText: boolean | null;
  /** Extracted text per page (populated lazily). */
  pageTexts: Map<number, string>;
  /** Currently visible page numbers in the viewport (for AI context). */
  visiblePages: Set<number>;
}

/** PDF tab metadata persisted in workspace storage; bytes live in the local PDF cache. */
export interface PdfTabMeta {
  id: PdfTabId;
  name: string;
  currentPage: number;
  zoom: number;
}

/** Workspace tab metadata; PDF bytes and file handles are stored separately in IndexedDB. */
export interface PdfWorkspaceSavedState {
  tabs: PdfTabMeta[];
  activeName: string | null;

}

/** Active-document summary exposed to other modules (e.g., AI context builder). */
export interface ActivePdfContext {
  kind: "pdf";
  tabId: PdfTabId;
  name: string;
  currentPage: number;
  totalPages: number | undefined;
  visiblePages: number[];
  /** Extracted text for the visible pages + margin. Empty string if no text. */
  visibleText: string;
}

/** Active CodeMirror text document; content is the live editor value, not yet truncated or redacted. */
export interface ActiveTextContext {
  kind: "text";
  tabId: PdfTabId;
  name: string;
  content: string;
  dirty: boolean;
}

export type ActiveDocumentContext = ActivePdfContext | ActiveTextContext;

/** Events emitted by the PDF workspace. */
export type PdfWorkspaceEvent =
  | { type: "tab-opened"; tabId: PdfTabId; name: string }
  | { type: "tab-closed"; tabId: PdfTabId }
  | { type: "tab-activated"; tabId: PdfTabId }
  | { type: "page-changed"; tabId: PdfTabId; page: number }
  | { type: "visible-pages-changed"; tabId: PdfTabId }
  | { type: "zoom-changed"; tabId: PdfTabId; zoom: number };

/** Handle returned by mountPdfWorkspace. */
export interface PdfWorkspaceHandle {
  /** Open a File object as a new tab (or switch to it if already open). */
  openFile(file: File): Promise<void>;
  /** Switch to a PDF tab (the active one when null) and scroll to a page; false when the tab is unknown (null) or no longer open, or the page is out of range. */
  goToPage(tabId: string | null, page: number): boolean;
  /** Close a tab by ID. */
  closeTab(id: PdfTabId): void;
  /** Get context about the currently active document (PDF or text) for AI use. */
  getActiveContext(options?: { light?: boolean }): ActiveDocumentContext | null;
  /** Restore cached PDFs and their saved page/zoom state. */
  restoreState(state: PdfWorkspaceSavedState): Promise<void>;
  /** Enable or disable local caching of open PDF bytes. */
  setPersistenceEnabled(enabled: boolean): Promise<void>;
  /** Read current tab metadata without PDF bytes. */
  getSavedState(): PdfWorkspaceSavedState;
  /** Subscribe to workspace events. Returns unsubscribe fn. */
  onEvent(listener: (event: PdfWorkspaceEvent) => void): () => void;
  /** Dispose the workspace and all tabs. */
  dispose(): void;
}
