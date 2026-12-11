import { isRecord } from "./assistant-settings.ts";
import { redactSensitiveText } from "./redact.ts";
import { parseTerminalTargetMarker } from "./terminal-target.ts";
import { extractExitCode, extractToolArtifacts, type ToolArtifact } from "./tool-artifacts.ts";

export const MAX_TOOL_ARGS_CHARS = 200;
export const MAX_TOOL_OUTPUT_CHARS = 600;

/** Answer sent to the model when the student declines a proposed command. */
export const COMMAND_REJECTED_ANSWER = "Command rejected by user. Do not run it; continue or explain an alternative.";

export type ProjectedToolOutcome =
  | { status: "running" }
  | { status: "ok"; output: string; truncated?: true }
  | { status: "error"; output: string; truncated?: true };

export interface ProjectedToolCall {
  id: string;
  name: string;
  /** Redacted, truncated summary of the main arguments. */
  args: string;
  outcome: ProjectedToolOutcome;
  /** Links and pages the call produced; present only when it succeeded and produced some. */
  artifacts?: ToolArtifact[];
  /** Exit code of a finished exec_command. */
  exitCode?: number;
}

export interface ProjectedAssistantMessage {
  role: "user" | "assistant";
  text: string;
  toolCalls?: ProjectedToolCall[];
  /** The model run behind this assistant message ended in an error. */
  failed?: true;
  /** User messages only: key of the terminal the question was asked for. */
  terminalTarget?: string;
  /** Raw history range [historyStart, historyEnd) behind this message: where an edit or a branch cuts. */
  historyStart?: number;
  historyEnd?: number;
}

export interface ProjectedPendingCommand {
  toolCallId: string;
  toolName: string;
  command: string;
  reason: string;
}

export interface ProjectedAgentSnapshot {
  sessionId: string;
  status: "idle" | "running" | "waiting" | "error" | "interrupted";
  error?: string;
  messages: ProjectedAssistantMessage[];
  pendingCommands: ProjectedPendingCommand[];
  activeTool?: string;
}

const AGENT_STATUSES: readonly ProjectedAgentSnapshot["status"][] = ["idle", "running", "waiting", "error", "interrupted"];

function isAgentStatus(value: unknown): value is ProjectedAgentSnapshot["status"] {
  return AGENT_STATUSES.some((status) => status === value);
}

function isProjectedToolOutcome(value: unknown): value is ProjectedToolOutcome {
  if (!isRecord(value)) return false;
  if (value.status === "running") return true;
  return (value.status === "ok" || value.status === "error") && typeof value.output === "string";
}

function isProjectedToolCall(value: unknown): value is ProjectedToolCall {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string"
    && typeof value.args === "string" && isProjectedToolOutcome(value.outcome);
}

function isHistoryIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isProjectedAssistantMessage(value: unknown): value is ProjectedAssistantMessage {
  return isRecord(value)
    && (value.role === "user" || value.role === "assistant")
    && typeof value.text === "string"
    && (value.failed === undefined || value.failed === true)
    && (value.terminalTarget === undefined || typeof value.terminalTarget === "string")
    && (value.historyStart === undefined || isHistoryIndex(value.historyStart))
    && (value.historyEnd === undefined || isHistoryIndex(value.historyEnd))
    && (value.toolCalls === undefined || (Array.isArray(value.toolCalls) && value.toolCalls.every(isProjectedToolCall)));
}

function isProjectedPendingCommand(value: unknown): value is ProjectedPendingCommand {
  return isRecord(value) && typeof value.toolCallId === "string" && typeof value.toolName === "string"
    && typeof value.command === "string" && typeof value.reason === "string";
}

/** Boundary guard for snapshots arriving over IPC notifications or calls. */
export function parseProjectedAgentSnapshot(raw: unknown): ProjectedAgentSnapshot | null {
  if (!isRecord(raw) || typeof raw.sessionId !== "string") return null;
  const { status, messages, pendingCommands, error, activeTool } = raw;
  if (!isAgentStatus(status)) return null;
  if (!Array.isArray(messages) || !messages.every(isProjectedAssistantMessage)) return null;
  if (!Array.isArray(pendingCommands) || !pendingCommands.every(isProjectedPendingCommand)) return null;
  if (error !== undefined && typeof error !== "string") return null;
  if (activeTool !== undefined && typeof activeTool !== "string") return null;
  return {
    sessionId: raw.sessionId,
    status,
    messages,
    pendingCommands,
    ...(error === undefined ? {} : { error }),
    ...(activeTool === undefined ? {} : { activeTool }),
  };
}

interface RawContentPart {
  type?: unknown;
  text?: unknown;
  name?: unknown;
  id?: unknown;
  arguments?: unknown;
}

interface RawMessage {
  role?: unknown;
  content?: unknown;
  toolCallId?: unknown;
  isError?: unknown;
  stopReason?: unknown;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function safe(value: string, max: number): string {
  return truncate(redactSensitiveText(value), max);
}

function summarizeArgs(name: string, rawArgs: unknown): string {
  const args = rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {};
  const str = (key: string): string | undefined => {
    const v = args[key];
    return typeof v === "string" || typeof v === "number" ? String(v) : undefined;
  };
  let summary: string;
  if (name === "exec_command") summary = str("command") ?? "";
  else if (name === "web_search") summary = str("query") ?? "";
  else if (name === "web_fetch") summary = str("url") ?? "";
  else if (name === "propose_lab_check") summary = str("title") ?? "";
  else if (name === "read_pdf") {
    const pages = str("pages");
    const question = str("question");
    summary = [pages && `pages: ${pages}`, question && `question: ${question}`].filter(Boolean).join(" · ");
  } else {
    summary = Object.entries(args)
      .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(" · ");
  }
  return safe(summary, MAX_TOOL_ARGS_CHARS);
}

function resultOutcome(fullText: string, isError: boolean): ProjectedToolOutcome {
  const redacted = redactSensitiveText(fullText);
  const output = truncate(redacted, MAX_TOOL_OUTPUT_CHARS);
  const truncated = output.length < redacted.length ? { truncated: true as const } : {};
  return isError ? { status: "error", output, ...truncated } : { status: "ok", output, ...truncated };
}

export function extractUserQuestionText(rawText: string): string {
  const trimmed = rawText.trim();
  const prefix = "User question:\n";
  const body = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
  const contextMarker = body.search(/\n\n<(?:active_pdf|active_document|terminal_output|learner_context|terminal_target)\b/);
  return (contextMarker >= 0 ? body.slice(0, contextMarker) : body).trim();
}

type NamedToolCall = RawContentPart & { name: string };

function extractTextFromContent(content: unknown): { text: string; toolCalls: NamedToolCall[] } {
  if (typeof content === "string") return { text: content, toolCalls: [] };
  if (!Array.isArray(content)) return { text: "", toolCalls: [] };

  const textParts: string[] = [];
  const toolCalls: NamedToolCall[] = [];
  for (const part of content as RawContentPart[]) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
      textParts.push(part.text);
    } else if (part.type === "toolCall" && typeof part.name === "string") {
      toolCalls.push({ ...part, name: part.name });
    }
  }
  return { text: textParts.join(""), toolCalls };
}

export function projectAgentSnapshot(snapshot: {
  id: string;
  status: "idle" | "running" | "waiting" | "error" | "interrupted";
  error?: string;
  messages: readonly unknown[];
  pending: readonly { toolCallId: string; toolName: string; input: unknown }[];
  partial?: { content?: unknown } | null;
}): ProjectedAgentSnapshot {
  const projected: ProjectedAssistantMessage[] = [];
  let currentAssistant: ProjectedAssistantMessage | null = null;
  let activeTool: string | undefined;

  const results = new Map<string, RawMessage>();
  for (const raw of snapshot.messages as RawMessage[]) {
    if (raw && typeof raw === "object" && raw.role === "toolResult" && typeof raw.toolCallId === "string") {
      results.set(raw.toolCallId, raw);
    }
  }

  const appendAssistant = (content: unknown, index: number, failed = false): void => {
    const { text, toolCalls } = extractTextFromContent(content);
    if (failed && currentAssistant) currentAssistant.failed = true;
    if (!currentAssistant) {
      currentAssistant = { role: "assistant", text: "", toolCalls: [], historyStart: index, historyEnd: snapshot.messages.length };
      projected.push(currentAssistant);
      if (failed) currentAssistant.failed = true;
    }
    if (text) {
      currentAssistant.text = currentAssistant.text
        ? `${currentAssistant.text}\n\n${text}`
        : text;
    }
    for (const part of toolCalls) {
      const { name } = part;
      const id = typeof part.id === "string" ? part.id : `${name}-${currentAssistant.toolCalls!.length}`;
      const result = results.get(id);
      const fullText = result ? extractTextFromContent(result.content).text : "";
      const outcome = result ? resultOutcome(fullText, result.isError === true) : { status: "running" as const };
      const artifacts = outcome.status === "ok" ? extractToolArtifacts(name, part.arguments, fullText) : [];
      const exitCode = outcome.status === "ok" ? extractExitCode(name, fullText) : undefined;
      currentAssistant.toolCalls!.push({
        id,
        name,
        args: summarizeArgs(name, part.arguments),
        outcome,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        ...(exitCode === undefined ? {} : { exitCode }),
      });
      activeTool = name;
    }
  };

  (snapshot.messages as RawMessage[]).forEach((raw, index) => {
    if (!raw || typeof raw !== "object") return;
    if (raw.role === "user") {
      const { text } = extractTextFromContent(raw.content);
      const clean = extractUserQuestionText(text);
      if (currentAssistant) currentAssistant.historyEnd = index;
      if (clean) {
        const terminalTarget = parseTerminalTargetMarker(text);
        projected.push({ role: "user", text: clean, ...(terminalTarget ? { terminalTarget } : {}), historyStart: index, historyEnd: index + 1 });
      }
      currentAssistant = null;
      activeTool = undefined;
    } else if (raw.role === "assistant") {
      appendAssistant(raw.content, index, raw.stopReason === "error");
    }
  });

  if (snapshot.partial) appendAssistant(snapshot.partial.content, snapshot.messages.length);

  if (snapshot.status !== "running") {
    activeTool = undefined;
  }

  const pendingCommands: ProjectedPendingCommand[] = snapshot.pending.filter((item) => item.toolName === "exec_command").map((item) => {
    const input = (item.input ?? {}) as Record<string, unknown>;
    return {
      toolCallId: item.toolCallId,
      toolName: item.toolName,
      command: typeof input.command === "string" ? input.command : "",
      reason: typeof input.reason === "string" ? input.reason : "",
    };
  });

  return {
    sessionId: snapshot.id,
    status: snapshot.status,
    error: snapshot.error,
    messages: projected,
    pendingCommands,
    activeTool,
  };
}

/**
 * A resend appends the same question again after the failed answer (the SDK cannot drop messages).
 * The repeated user turn is hidden so the conversation shows the question once.
 */
export function visibleMessages(messages: readonly ProjectedAssistantMessage[]): ProjectedAssistantMessage[] {
  const out: ProjectedAssistantMessage[] = [];
  let previousUser = -1;
  messages.forEach((message, index) => {
    if (message.role !== "user") {
      out.push(message);
      return;
    }
    const between = messages.slice(previousUser + 1, index);
    const previous = previousUser >= 0 ? messages[previousUser] : undefined;
    const afterFailedAnswer = between.length === 1
      && between[0]!.role === "assistant"
      && (between[0]!.toolCalls?.length ?? 0) === 0
      && (between[0]!.failed === true || between[0]!.text.trim() === "");
    previousUser = index;
    if (previous && afterFailedAnswer && previous.text.trim() === message.text.trim()) return;
    out.push(message);
  });
  return out;
}
