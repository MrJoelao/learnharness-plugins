/**
 * PDF core utilities — pure functions, no DOM, no PDF.js.
 * These can be unit-tested without a browser environment.
 */

import type { PdfTabId, PdfTabMeta, PdfTabState } from "../types/pdf.ts";

/** Generate a new unique PdfTabId. */
export function newTabId(): PdfTabId {
  return crypto.randomUUID() as PdfTabId;
}

/** Clamp a page number within valid range. */
export function clampPage(page: number, totalPages: number): number {
  return Math.max(1, Math.min(totalPages, Math.round(page)));
}

/** Clamp zoom to a reasonable range. */
export function clampZoom(zoom: number): number {
  return Math.max(0.25, Math.min(5.0, zoom));
}

/** Create initial tab state for a newly opened file. */
export function createTabState(id: PdfTabId, name: string): PdfTabState {
  return {
    id,
    name,
    totalPages: undefined,
    currentPage: 1,
    zoom: 1.0,
    hasText: null,
    pageTexts: new Map(),
    visiblePages: new Set(),
  };
}

/** Serialise tab state to persisted metadata (no byte content). */
export function tabStateToMeta(state: PdfTabState): PdfTabMeta {
  return {
    id: state.id,
    name: state.name,
    currentPage: state.currentPage,
    zoom: state.zoom,
  };
}

/** Build visible-page text for the AI context (page ± margin). */
export function buildVisibleText(
  state: PdfTabState,
  margin = 1
): string {
  const pages = [...state.visiblePages];
  if (pages.length === 0) {
    // fall back to current page
    pages.push(state.currentPage);
  }
  const min = Math.max(1, Math.min(...pages) - margin);
  const max = state.totalPages
    ? Math.min(state.totalPages, Math.max(...pages) + margin)
    : Math.max(...pages) + margin;

  const parts: string[] = [];
  for (let p = min; p <= max; p++) {
    const text = state.pageTexts.get(p);
    if (text) {
      parts.push(`--- Page ${p} ---\n${text}`);
    }
  }
  return parts.join("\n\n");
}

/** Zoom levels exposed in the toolbar dropdown. */
export const ZOOM_PRESETS: Array<{ label: string; value: number }> = [
  { label: "25%", value: 0.25 },
  { label: "50%", value: 0.5 },
  { label: "75%", value: 0.75 },
  { label: "100%", value: 1.0 },
  { label: "125%", value: 1.25 },
  { label: "150%", value: 1.5 },
  { label: "200%", value: 2.0 },
];

/** Supported file types (MIME + extension check). */
export function isPdfFile(file: File): boolean {
  return (
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}
