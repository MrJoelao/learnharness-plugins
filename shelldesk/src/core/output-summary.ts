/** Condense large command output for the assistant. Pure: the model call lives in the backend. */

export const SUMMARIZE_THRESHOLD_CHARS = 8000;
const TAIL_CHARS = 1500;
const MAX_ITEMS = 30;
const MAX_ITEM_CHARS = 300;

export interface LogSummary {
  summary: string;
  keyErrors: string[];
  relevantLines: string[];
}

export function fenceUntrustedOutput(text: string): string {
  return `<untrusted_output>\n${text.replace(/<\/?untrusted_output/gi, "")}\n</untrusted_output>`;
}

export function needsSummary(text: string): boolean {
  return text.length > SUMMARIZE_THRESHOLD_CHARS;
}

export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const marker = `\n... [${text.length - max + 40} characters truncated] ...\n`;
  const keep = Math.max(0, max - marker.length);
  const head = Math.ceil(keep / 2);
  return `${text.slice(0, head)}${marker}${text.slice(text.length - (keep - head))}`;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value.slice(0, MAX_ITEMS).map((item) => item.slice(0, MAX_ITEM_CHARS));
}

/** Validate an untrusted worker result; null means "use the safe truncation". */
export function parseLogSummary(value: unknown): LogSummary | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const keyErrors = stringList(record.keyErrors);
  const relevantLines = stringList(record.relevantLines);
  if (typeof record.summary !== "string" || !record.summary.trim() || !keyErrors || !relevantLines) return null;
  return { summary: record.summary.slice(0, 1000), keyErrors, relevantLines };
}

/** Small output passes through; large output becomes the summary plus a tail, or a bounded truncation. */
export function condenseOutput(text: string, summary: LogSummary | null): string {
  if (!needsSummary(text)) return text;
  if (!summary) return truncateMiddle(text, SUMMARIZE_THRESHOLD_CHARS);
  const sections = [
    `[Output was ${text.length} characters and has been summarized.]`,
    `Summary: ${summary.summary}`,
    summary.keyErrors.length > 0 && `Key errors:\n${summary.keyErrors.map((line) => `- ${line}`).join("\n")}`,
    summary.relevantLines.length > 0 && `Relevant lines:\n${summary.relevantLines.map((line) => `- ${line}`).join("\n")}`,
    `Last ${TAIL_CHARS} characters of the original output:\n${text.slice(-TAIL_CHARS)}`,
  ];
  return sections.filter(Boolean).join("\n\n");
}
