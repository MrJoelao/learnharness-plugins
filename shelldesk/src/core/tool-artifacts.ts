import { redactSensitiveText } from "./redact.ts";

/** Something a tool step produced that the student can open or check. */
export type ToolArtifact =
  | { kind: "link"; title: string; url: string }
  | { kind: "pages"; pages: string; numbers: number[]; more: number; tabId: string | null };

const MAX_LINKS = 10;
const MAX_TITLE_CHARS = 120;
export const MAX_PAGE_CHIPS = 30;
const MAX_PARSED_PAGES = 5000;
const MAX_PAGE_NUMBER = 1_000_000;

function isPageNumber(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 1 && n <= MAX_PAGE_NUMBER;
}

/** «2, 3» or «1-4, 7» as the first page numbers; `more` counts the ones past the cap. Ranges expand; malformed, reversed, zero or out-of-bounds entries are ignored. Result is sorted and unique. */
export function parsePageList(pages: string): { numbers: number[]; more: number } {
  const seen = new Set<number>();
  for (const part of pages.split(",")) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/.exec(part);
    if (!match) continue;
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    if (!isPageNumber(from) || !isPageNumber(to) || from > to) continue;
    for (let page = from, steps = 0; page <= to && steps < MAX_PARSED_PAGES; page++, steps++) seen.add(page);
  }
  const all = [...seen].sort((x, y) => x - y);
  return { numbers: all.slice(0, MAX_PAGE_CHIPS), more: Math.max(0, all.length - MAX_PAGE_CHIPS) };
}

export type PageSpecResult =
  | { kind: "ok"; pages: string }
  | { kind: "outside" }
  | { kind: "invalid"; part: string };

/** Keeps only the part of a page spec («18-22», «2, 9») that exists in a PDF of `total` pages. Any part that is not a page or range (or is reversed or zero) makes the whole spec `invalid`, so nothing is read silently. Syntax is checked the same way whether or not `total` is known. */
export function clampPageSpec(spec: string, total: number | undefined): PageSpecResult {
  const kept: string[] = [];
  for (const part of spec.split(",")) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/.exec(part);
    const from = match ? Number(match[1]) : 0;
    const rawTo = match ? (match[2] === undefined ? from : Number(match[2])) : 0;
    if (!match || from < 1 || from > rawTo) return { kind: "invalid", part: part.trim() };
    const to = Math.min(rawTo, total ?? rawTo);
    if (from > to) continue;
    kept.push(from === to ? String(from) : `${from}-${to}`);
  }
  return kept.length ? { kind: "ok", pages: kept.join(", ") } : { kind: "outside" };
}

/** http(s) only, no embedded credentials, nothing the redactor would alter. */
export function safeHttpUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return redactSensitiveText(url.href) === url.href ? url.href : null;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function parseSearchResults(output: string): ToolArtifact[] {
  const links: ToolArtifact[] = [];
  const pattern = /^\s*\d+\.\s+(.+)\n\s*URL:\s*(\S+)/gm;
  for (const match of output.matchAll(pattern)) {
    const url = safeHttpUrl(match[2]!);
    if (!url) continue;
    const title = clip(redactSensitiveText(match[1]!.trim()), MAX_TITLE_CHARS);
    links.push({ kind: "link", title: title || new URL(url).hostname, url });
    if (links.length >= MAX_LINKS) break;
  }
  return links;
}

function stringArg(args: unknown, key: string): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Artifacts of a finished, successful tool call, read from its full output
 * (before the projection truncates it).
 */
export function extractToolArtifacts(name: string, args: unknown, output: string): ToolArtifact[] {
  if (name === "web_search") return parseSearchResults(output);
  if (name === "web_fetch") {
    const url = safeHttpUrl(stringArg(args, "url") ?? "");
    return url ? [{ kind: "link", title: new URL(url).hostname, url }] : [];
  }
  if (name === "read_pdf") {
    const header = /^\[PDF pages read:\s*([^\]]+)\]/.exec(output);
    const pages = header?.[1]?.trim() ?? stringArg(args, "pages");
    if (!pages) return [];
    const tabId = /^\[PDF pages read:[^\n]*?\]\s*\[PDF tab:\s*([^\]\s]+)\]/.exec(output)?.[1] ?? null;
    return [{ kind: "pages", pages: clip(pages, 40), ...parsePageList(pages), tabId }];
  }
  return [];
}

/** Exit code printed by the exec_command tool, if the output carries one. */
export function extractExitCode(name: string, output: string): number | undefined {
  if (name !== "exec_command") return undefined;
  const match = /^Exit code:\s*(-?\d+)/m.exec(output);
  return match ? Number(match[1]) : undefined;
}
