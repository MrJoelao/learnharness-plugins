/** Build bounded, explicit assistant context. Pure functions, no DOM or host APIs. */

import { DEFAULT_ASSISTANT_SYSTEM_PROMPT } from "./assistant-settings.ts";
import { redactSensitiveText } from "./redact.ts";
import { formatEpisodesForPrompt, type TerminalEpisode } from "./terminal-episodes.ts";
import { formatTerminalTargetMarker } from "./terminal-target.ts";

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
  learning?: { text: string; sourceLabel: string; items?: readonly string[] };
  systemPrompt?: string;
  /** Episodes the user explicitly attached to this one request (e.g. via the stuck hint), sent even when includeTerminal is off. */
  attachedEpisodes?: readonly TerminalEpisode[];
  /** Key of the open terminal, recorded so suggested commands can be checked against it. */
  terminalTargetKey?: string;
}

export interface AssistantContextResult {
  systemPrompt: string;
  userMessage: string;
  /** Human-readable preview; request uses separate system and user roles. */
  prompt: string;
  sources: ContextSource[];
  notices: string[];
}

/** What a request includes, as data. `formatContextSource` renders it for the student; the model never sees these. */
export type ContextSource =
  | { kind: "pdf"; name: string; pages: number[] }
  | { kind: "document"; name: string; dirty: boolean }
  | { kind: "terminal-episodes"; count: number; target: string }
  | { kind: "terminal-output"; target: string }
  | { kind: "terminal-attached"; command: string | null }
  | { kind: "learning"; label: string };

function unreachable(value: never): never {
  throw new Error(`Unhandled context source: ${JSON.stringify(value)}`);
}

export function formatContextSource(source: ContextSource): string {
  switch (source.kind) {
    case "pdf": {
      const first = source.pages[0];
      const last = source.pages.at(-1);
      const pages = first === last ? `pagina ${first}` : `pagine ${first}–${last}`;
      return `PDF «${source.name}», ${pages} (visibili più margine)`;
    }
    case "document":
      return `File «${source.name}»${source.dirty ? " (modifiche non salvate incluse)" : ""}`;
    case "terminal-episodes":
      return `Terminale: ${source.count} ${source.count === 1 ? "comando recente" : "comandi recenti"} (${source.target})`;
    case "terminal-output":
      return `Output del terminale (${source.target})`;
    case "terminal-attached":
      return `Terminale: errore allegato${source.command ? ` («${source.command}»)` : ""}`;
    case "learning":
      return source.label;
    default:
      return unreachable(source);
  }
}

const MAX_PDF_CHARS = 18_000;
export const MAX_DOCUMENT_CHARS = 18_000;
const MAX_TERMINAL_CHARS = 4_000;
const MAX_LEARNING_CHARS = 1_500;
const MAX_ATTACHED_PREVIOUS = 2;
const MAX_ATTACHED_LABEL_CHARS = 60;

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

/** The stuck episode plus up to two earlier finished runs of the same command, oldest first. */
export function pickAttachedEpisodes(episodes: readonly TerminalEpisode[], episodeId: string): TerminalEpisode[] {
  const index = episodes.findIndex((episode) => episode.id === episodeId);
  const stuck = episodes[index];
  if (!stuck) return [];
  const command = stuck.command?.trim() || null;
  const previous = command === null ? [] : episodes
    .slice(0, index)
    .filter((episode) => episode.endedAt !== null && episode.command?.trim() === command)
    .slice(-MAX_ATTACHED_PREVIOUS);
  return [...previous, stuck];
}

/** Episodes this request carries: the user's attachment, unless the terminal setting already sends them. */
function episodesForRequest(input: AssistantContextSelection): { episodes: readonly TerminalEpisode[]; attached: boolean } {
  const regular = input.includeTerminal ? input.terminal?.episodes ?? [] : [];
  if (regular.length > 0 || !input.terminal || !input.attachedEpisodes?.length) return { episodes: regular, attached: false };
  return { episodes: input.attachedEpisodes, attached: true };
}

/** Compact composer-chip label naming the kinds of sources the next send includes. */
export function assistantContextChipLabel(sources: readonly ContextSource[]): string {
  const kinds = [...new Set(sources.map((source) => chipKind(source)))];
  return kinds.length ? `Contesto · ${kinds.join(", ")}` : "Nessun contesto";
}

function chipKind(source: ContextSource): string {
  switch (source.kind) {
    case "pdf":
      return "PDF";
    case "document":
      return "file";
    case "terminal-episodes":
    case "terminal-output":
    case "terminal-attached":
      return "terminale";
    case "learning":
      return "studio";
    default:
      return unreachable(source);
  }
}

/** Single source of truth for what a request will include; used by the pre-send preview and the real send. */
export function describeAssistantContext(input: AssistantContextSelection): { sources: ContextSource[]; notices: string[]; learningItems: string[] } {
  const sources: ContextSource[] = [];
  const notices: string[] = [];

  if (input.includePdf && input.pdf) {
    if (!pdfIsReadable(input.pdf)) {
      notices.push(`“${input.pdf.name}” non contiene testo estraibile: l’assistente non può leggere questa scansione.`);
    } else {
      sources.push({ kind: "pdf", name: input.pdf.name, pages: pdfIncludedPages(input.pdf) });
      if (input.pdf.text.length > MAX_PDF_CHARS) notices.push("Contesto PDF limitato a 18.000 caratteri.");
    }
  }

  if (input.includePdf && input.document) {
    if (isSensitiveDocument(input.document.name, input.document.content)) {
      notices.push(`“${input.document.name}” è escluso dal contesto AI per sicurezza.`);
    } else {
      sources.push({ kind: "document", name: input.document.name, dirty: input.document.dirty });
      if (input.document.content.length > MAX_DOCUMENT_CHARS) notices.push("Contesto del documento limitato a 18.000 caratteri.");
    }
  }

  const { episodes, attached } = episodesForRequest(input);
  if (attached && input.terminal) {
    const command = episodes.at(-1)?.command?.trim().replace(/\s+/g, " ").slice(0, MAX_ATTACHED_LABEL_CHARS);
    sources.push({ kind: "terminal-attached", command: command || null });
    notices.push("Errore del terminale allegato su tua richiesta. Le credenziali comuni sono state oscurate.");
  } else if (episodes.length > 0 && input.terminal) {
    sources.push({ kind: "terminal-episodes", count: episodes.length, target: input.terminal.target });
    if (episodes.some((e) => e.source === "heuristic" && e.endedAt !== null && e.exitCode === null)) {
      notices.push("Integrazione shell (OSC 133) non rilevata: i codici di uscita potrebbero mancare.");
    }
    notices.push("L’output del terminale non è attendibile. Le credenziali comuni sono state oscurate; controlla l’anteprima prima di inviare.");
  } else if (input.includeTerminal && input.terminal?.output.trim()) {
    sources.push({ kind: "terminal-output", target: input.terminal.target });
    notices.push("L’output del terminale non è attendibile. Le credenziali comuni sono state oscurate; controlla l’anteprima prima di inviare.");
  }

  if (input.learning && learningText(input)) {
    sources.push({ kind: "learning", label: input.learning.sourceLabel });
    notices.push("Storico delle verifiche pratiche, non istruzioni");
  }

  return { sources, notices, learningItems: learningText(input) ? [...(input.learning?.items ?? [])] : [] };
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

  const terminalEpisodes = episodesForRequest(input).episodes;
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

  const targetMarker = input.terminalTargetKey ? formatTerminalTargetMarker(input.terminalTargetKey) : "";
  if (targetMarker) sections.push(targetMarker);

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
