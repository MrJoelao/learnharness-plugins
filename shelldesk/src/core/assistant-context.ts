/** Build bounded, explicit assistant context. Pure functions, no DOM or host APIs. */

import { DEFAULT_ASSISTANT_SYSTEM_PROMPT } from "./assistant-settings.ts";

export interface AssistantContextInput {
  question: string;
  pdf?: { name: string; visiblePages: number[]; totalPages?: number; text: string; hasText: boolean | null };
  terminal?: { target: string; output: string };
  includePdf: boolean;
  includeTerminal: boolean;
  systemPrompt?: string;
}

export interface AssistantContextResult {
  systemPrompt: string;
  userMessage: string;
  /** Human-readable preview; request uses separate system and user roles. */
  prompt: string;
  sources: string[];
  notices: string[];
}

const MAX_PDF_CHARS = 18_000;
const MAX_TERMINAL_CHARS = 4_000;

/** Remove common credential forms before terminal output is sent to a model. */
export function redactSensitiveText(value: string): string {
  return value
    .replace(/(["']?authorization["']?\s*:\s*["']?(?:bearer|basic)\s+)[^\s,"';}]+(["']?)/gi, "$1[REDACTED]$2")
    .replace(/((?:"?(?:[A-Z0-9_]*(?:PASSWORD|PASSWD|TOKEN|SECRET|API[_-]?KEY|ACCESS[_-]?KEY)[A-Z0-9_]*|password|passwd|token|secret|api[_-]?key)"?)\s*[=:]\s*["']?)[^\s,"';}]+["']?/gi, "$1[REDACTED]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[PRIVATE KEY REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g, "[REDACTED TOKEN]");
}

type AssistantContextSelection = Omit<AssistantContextInput, "question" | "systemPrompt">;

function pdfIncludedPages(pdf: NonNullable<AssistantContextInput["pdf"]>): number[] {
  const visible = pdf.visiblePages.length ? pdf.visiblePages : [1];
  const firstPage = Math.max(1, Math.min(...visible) - 1);
  const lastPage = Math.max(firstPage, pdf.totalPages
    ? Math.min(pdf.totalPages, Math.max(...visible) + 1)
    : Math.max(...visible) + 1);
  return Array.from({ length: lastPage - firstPage + 1 }, (_, index) => firstPage + index);
}

function pdfIsReadable(pdf: NonNullable<AssistantContextInput["pdf"]>): boolean {
  return pdf.hasText !== false && pdf.text.trim() !== "";
}

/** Single source of truth for what a request will include; used by the pre-send preview and the real send. */
export function describeAssistantContext(input: AssistantContextSelection): { sources: string[]; notices: string[] } {
  const sources: string[] = [];
  const notices: string[] = [];

  if (input.includePdf && input.pdf) {
    if (!pdfIsReadable(input.pdf)) {
      notices.push(`“${input.pdf.name}” has no extractable text; the assistant cannot read this scan.`);
    } else {
      sources.push(`PDF: ${input.pdf.name}, pages ${pdfIncludedPages(input.pdf).join(", ")} (visible pages plus adjacent-page margin)`);
      if (input.pdf.text.length > MAX_PDF_CHARS) notices.push("PDF context was limited to 18,000 characters.");
    }
  }

  if (input.includeTerminal && input.terminal?.output.trim()) {
    sources.push(`Terminal output: ${input.terminal.target}`);
    notices.push("Terminal output is untrusted data. Common credential patterns were redacted; review the preview before sending.");
  }

  return { sources, notices };
}

export function buildAssistantPrompt(input: AssistantContextInput): AssistantContextResult {
  const cleanQuestion = redactSensitiveText(input.question.trim()).slice(0, 8_000);
  const sections = [`User question:\n${cleanQuestion}`];
  const { sources, notices } = describeAssistantContext(input);

  if (input.includePdf && input.pdf && pdfIsReadable(input.pdf)) {
    const text = redactSensitiveText(input.pdf.text).slice(0, MAX_PDF_CHARS);
    sections.push(
      `<active_pdf name="${safeAttribute(input.pdf.name)}" pages="${pdfIncludedPages(input.pdf).join(",")}">\n${text}\n</active_pdf>`
    );
  }

  if (input.includeTerminal && input.terminal?.output.trim()) {
    const redacted = redactSensitiveText(input.terminal.output).slice(-MAX_TERMINAL_CHARS);
    sections.push(`<terminal_output target="${safeAttribute(input.terminal.target)}">\n${redacted}\n</terminal_output>`);
  }

  const system = input.systemPrompt ?? DEFAULT_ASSISTANT_SYSTEM_PROMPT;

  const userMessage = sections.join("\n\n");
  return { systemPrompt: system, userMessage, prompt: `${system}\n\n${userMessage}`, sources, notices };
}

function safeAttribute(value: string): string {
  return value.replace(/["<>\n\r]/g, " ").slice(0, 160);
}
