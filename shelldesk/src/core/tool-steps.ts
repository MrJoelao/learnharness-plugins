import { COMMAND_REJECTED_ANSWER, type ProjectedToolCall } from "./agent-messages.ts";

export type ToolStepState = "running" | "waiting" | "ok" | "error" | "declined";
export type ToolStepIcon = "lookup" | "globe" | "file" | "terminal" | "checklist" | "tool";

export interface ToolStepLink {
  title: string;
  url: string;
  host: string;
}

export interface ToolStepView {
  id: string;
  state: ToolStepState;
  glyph: ToolStepIcon;
  label: string;
  /** The main argument: query, URL, command, page range. */
  target: string;
  /** Short fact about the result, shown on the collapsed row. */
  badge: { text: string; tone: "neutral" | "error" } | null;
  /** Spoken state, for assistive technology. */
  stateLabel: string;
  input: string | null;
  output: { title: string; text: string; truncated: boolean } | null;
  links: ToolStepLink[];
  pages: string | null;
  /** The pages of `pages` as numbers, each one can be opened in the PDF. */
  pageNumbers: number[];
  /** The call proposed a lab check whose card is in the conversation. */
  hasLabCheckCard: boolean;
}

interface ToolCopy {
  glyph: ToolStepIcon;
  running: string;
  ok: string;
  error: string;
  waiting?: string;
  declined?: string;
}

const TOOL_COPY: Record<string, ToolCopy> = {
  web_search: { glyph: "lookup", running: "Cerco sul web", ok: "Ricerca web", error: "Ricerca web non riuscita" },
  web_fetch: { glyph: "globe", running: "Leggo la pagina", ok: "Pagina letta", error: "Pagina non letta" },
  read_pdf: { glyph: "file", running: "Leggo il PDF", ok: "PDF letto", error: "Lettura PDF non riuscita" },
  exec_command: {
    glyph: "terminal",
    running: "Eseguo il comando",
    waiting: "Comando in attesa di conferma",
    ok: "Comando eseguito",
    error: "Comando non eseguito",
    declined: "Comando rifiutato",
  },
  propose_lab_check: { glyph: "checklist", running: "Preparo una verifica", ok: "Verifica proposta", error: "Verifica non valida" },
};

const STATE_LABEL: Record<ToolStepState, string> = {
  running: "in corso",
  waiting: "in attesa di conferma",
  ok: "completato",
  error: "errore",
  declined: "rifiutato",
};

function copyFor(name: string): ToolCopy {
  return TOOL_COPY[name] ?? { glyph: "tool", running: `Uso ${name}`, ok: name, error: `${name} non riuscito` };
}

function stateOf(call: ProjectedToolCall, awaiting: ReadonlySet<string>): ToolStepState {
  const { outcome } = call;
  if (outcome.status === "running") return awaiting.has(call.id) ? "waiting" : "running";
  if (outcome.status === "error") return "error";
  if (call.name === "exec_command" && outcome.output.startsWith(COMMAND_REJECTED_ANSWER)) return "declined";
  return "ok";
}

const MAX_PAGE_CHIPS = 30;

/** «2, 3» or «1-4, 7» as page numbers; ranges expand, junk is ignored. */
export function parsePageList(pages: string): number[] {
  const out: number[] = [];
  for (const part of pages.split(",")) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/.exec(part);
    if (!match) continue;
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    for (let page = from; page <= to && page >= 1 && out.length < MAX_PAGE_CHIPS; page++) {
      if (!out.includes(page)) out.push(page);
    }
  }
  return out;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function badgeOf(call: ProjectedToolCall, state: ToolStepState, links: ToolStepLink[], pages: string | null): ToolStepView["badge"] {
  if (state !== "ok") return null;
  if (call.exitCode !== undefined) return { text: `exit ${call.exitCode}`, tone: call.exitCode === 0 ? "neutral" : "error" };
  if (call.name === "web_search" && links.length > 0) return { text: links.length === 1 ? "1 risultato" : `${links.length} risultati`, tone: "neutral" };
  if (pages) return { text: `pag. ${pages}`, tone: "neutral" };
  return null;
}

/**
 * What the student sees for one tool call. `awaiting` holds the ids of calls
 * that wait for the student's confirmation, so they never read as running.
 */
export function describeToolStep(call: ProjectedToolCall, awaiting: ReadonlySet<string> = new Set()): ToolStepView {
  const copy = copyFor(call.name);
  const state = stateOf(call, awaiting);
  const label = state === "running" ? copy.running
    : state === "waiting" ? copy.waiting ?? copy.running
    : state === "declined" ? copy.declined ?? copy.ok
    : state === "error" ? copy.error
    : copy.ok;

  const links: ToolStepLink[] = [];
  let pages: string | null = null;
  for (const artifact of call.artifacts ?? []) {
    if (artifact.kind === "link") links.push({ title: artifact.title, url: artifact.url, host: hostOf(artifact.url) });
    else pages = artifact.pages;
  }

  const { outcome } = call;
  const text = outcome.status === "running" ? "" : outcome.output.trim();
  const showOutput = text !== ""
    && state !== "declined"
    && !(state === "ok" && call.name === "web_search" && links.length > 0)
    && !(state === "ok" && call.name === "propose_lab_check");

  return {
    id: call.id,
    state,
    glyph: copy.glyph,
    label,
    target: call.args,
    badge: badgeOf(call, state, links, pages),
    stateLabel: STATE_LABEL[state],
    input: call.args || null,
    output: showOutput
      ? {
          title: state === "error" ? "Errore" : call.name === "exec_command" ? "Output" : "Risultato",
          text,
          truncated: outcome.status !== "running" && outcome.truncated === true,
        }
      : null,
    links,
    pages,
    pageNumbers: pages ? parsePageList(pages) : [],
    hasLabCheckCard: call.name === "propose_lab_check" && state === "ok",
  };
}

/** «Ha proseguito senza: …» for tool calls that failed in an answer that still completed; null when none did. */
export function failedToolsNote(calls: readonly ProjectedToolCall[]): string | null {
  const labels: string[] = [];
  for (const call of calls) {
    if (call.outcome.status !== "error") continue;
    const text = copyFor(call.name).error;
    const label = text.charAt(0).toLowerCase() + text.slice(1);
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.length === 0 ? null : `Ha proseguito senza: ${labels.join(", ")}`;
}
