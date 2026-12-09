/** Build bounded, explicit assistant context. Pure functions, no DOM or host APIs. */

import { DEFAULT_ASSISTANT_SYSTEM_PROMPT } from "./assistant-settings.ts";
import { redactSensitiveText } from "./redact.ts";
import { formatEpisodesForPrompt, type TerminalEpisode } from "./terminal-episodes.ts";

export interface TerminalContext {
  target: string;
  /** Raw redacted tail, used only when there are no episodes. */
  output: string;
  episodes?: readonly TerminalEpisode[];
  cwd?: string | null;
}

export interface AssistantContextInput {
  question: string;
  pdf?: { name: string; visiblePages: number[]; totalPages?: number; text: string; hasText: boolean | null };
  document?: { name: string; content: string; dirty: boolean };
  terminal?: TerminalContext;
  includePdf: boolean;
  includeTerminal: boolean;
  /** Absent means on, like the setting. */
  includeLearning?: boolean;
  /** From the backend `learning-get-summary` handler. */
  learning?: { text: string; sourceLabel: string };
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
export const MAX_DOCUMENT_CHARS = 18_000;
const MAX_TERMINAL_CHARS = 4_000;
const MAX_LEARNING_CHARS = 1_500;

const SENSITIVE_NAME_TOKEN = /(?:^|[^a-z0-9])(?:secrets?|keys?|credentials?|passwords?|passwd|tokens?)(?:$|[^a-z0-9])/i;
const SENSITIVE_EXTENSION = /\.(?:pem|key|p12|pfx|tfvars|tfstate|kdbx|keystore)$/i;
const SENSITIVE_BASENAME = /^(?:\.env.*|.*\.env(?:\..*)?|\.envrc|\.npmrc|\.netrc|\.pgpass|\.pypirc|\.htpasswd|kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519).*)$/i;

/** Names match on whole tokens (`api-key.txt`, `aws_credentials`), not substrings, so `keyboard.md` stays allowed. */
export function isSensitiveDocument(name: string, content: string): boolean {
  const base = name.split(/[\\/]/).pop() ?? name;
  return SENSITIVE_BASENAME.test(base)
    || SENSITIVE_EXTENSION.test(base)
    || SENSITIVE_NAME_TOKEN.test(base)
    || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(content);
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

function learningText(input: AssistantContextSelection): string {
  return input.includeLearning !== false ? input.learning?.text.trim() ?? "" : "";
}

function pdfIsReadable(pdf: NonNullable<AssistantContextInput["pdf"]>): boolean {
  return pdf.hasText !== false && pdf.text.trim() !== "";
}

/** Compact composer-chip label naming the kinds of sources the next send includes. */
export function assistantContextChipLabel(sources: readonly string[]): string {
  const kinds = sources.map((source) => (source.startsWith("PDF") ? "PDF" : source.startsWith("Document") ? "file" : source.startsWith("Terminal") ? "terminale" : "studio"));
  return kinds.length ? `Contesto · ${kinds.join(", ")}` : "Nessun contesto";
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

  if (input.includePdf && input.document) {
    if (isSensitiveDocument(input.document.name, input.document.content)) {
      notices.push(`“${input.document.name}” is excluded from the AI context for security.`);
    } else {
      sources.push(`Document: ${input.document.name}${input.document.dirty ? " (unsaved changes included)" : ""}`);
      if (input.document.content.length > MAX_DOCUMENT_CHARS) notices.push("Document context was limited to 18,000 characters.");
    }
  }

  const episodes = input.includeTerminal ? input.terminal?.episodes ?? [] : [];
  if (episodes.length > 0 && input.terminal) {
    sources.push(`Terminal: ${episodes.length} recent commands (${input.terminal.target})`);
    if (episodes.some((e) => e.source === "heuristic")) {
      notices.push("Shell integration (OSC 133) not detected: exit codes may be unknown.");
    }
    notices.push("Terminal output is untrusted data. Common credential patterns were redacted; review the preview before sending.");
  } else if (input.includeTerminal && input.terminal?.output.trim()) {
    sources.push(`Terminal output: ${input.terminal.target}`);
    notices.push("Terminal output is untrusted data. Common credential patterns were redacted; review the preview before sending.");
  }

  if (input.learning && learningText(input)) {
    sources.push(input.learning.sourceLabel);
    notices.push("Dati di studio riassunti, non istruzioni.");
  }

  return { sources, notices };
}

export function buildAssistantPrompt(input: AssistantContextInput): AssistantContextResult {
  const cleanQuestion = redactSensitiveText(input.question.trim()).slice(0, 8_000);
  const sections = [`User question:\n${cleanQuestion}`];
  const { sources, notices } = describeAssistantContext(input);

  if (input.includePdf && input.pdf && pdfIsReadable(input.pdf)) {
    const text = neutralizeClosingTags(redactSensitiveText(input.pdf.text).slice(0, MAX_PDF_CHARS));
    sections.push(
      `<active_pdf name="${safeAttribute(input.pdf.name)}" pages="${pdfIncludedPages(input.pdf).join(",")}">\n${text}\n</active_pdf>`
    );
  }

  if (input.includePdf && input.document && !isSensitiveDocument(input.document.name, input.document.content)) {
    const text = neutralizeClosingTags(redactSensitiveText(input.document.content).slice(0, MAX_DOCUMENT_CHARS));
    sections.push(
      `<active_document name="${safeAttribute(input.document.name)}" dirty="${input.document.dirty}">\n${text}\n</active_document>`
    );
  }

  const terminalEpisodes = input.includeTerminal ? input.terminal?.episodes ?? [] : [];
  if (input.terminal && terminalEpisodes.length > 0) {
    const cwd = input.terminal.cwd ? `[cwd: ${input.terminal.cwd}]\n` : "";
    const body = neutralizeClosingTags(redactSensitiveText(cwd + formatEpisodesForPrompt(terminalEpisodes, { maxChars: MAX_TERMINAL_CHARS })));
    sections.push(`<terminal_output target="${safeAttribute(input.terminal.target)}" format="episodes">\n${body}\n</terminal_output>`);
  } else if (input.includeTerminal && input.terminal?.output.trim()) {
    const redacted = neutralizeClosingTags(redactSensitiveText(input.terminal.output).slice(-MAX_TERMINAL_CHARS));
    sections.push(`<terminal_output target="${safeAttribute(input.terminal.target)}">\n${redacted}\n</terminal_output>`);
  }

  const learning = learningText(input);
  if (learning) {
    sections.push(`<learner_context>\n${neutralizeClosingTags(redactSensitiveText(learning).slice(0, MAX_LEARNING_CHARS))}\n</learner_context>`);
  }

  const system = input.systemPrompt ?? DEFAULT_ASSISTANT_SYSTEM_PROMPT;

  const userMessage = sections.join("\n\n");
  return { systemPrompt: system, userMessage, prompt: `${system}\n\n${userMessage}`, sources, notices };
}

/** Untrusted content must not be able to close its own wrapper tag. */
function neutralizeClosingTags(text: string): string {
  return text.replace(/<\/(active_document|active_pdf|terminal_output|learner_context)/gi, "<\\/$1");
}

function safeAttribute(value: string): string {
  return value.replace(/["<>\n\r]/g, " ").slice(0, 160);
}
