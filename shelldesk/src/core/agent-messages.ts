import { redactSensitiveText } from "./redact.ts";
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
  const contextMarker = body.search(/\n\n<(?:active_pdf|active_document|terminal_output)\b/);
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

  const appendAssistant = (content: unknown): void => {
    const { text, toolCalls } = extractTextFromContent(content);
    if (!currentAssistant) {
      currentAssistant = { role: "assistant", text: "", toolCalls: [] };
      projected.push(currentAssistant);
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

  for (const raw of snapshot.messages as RawMessage[]) {
    if (!raw || typeof raw !== "object") continue;
    if (raw.role === "user") {
      const { text } = extractTextFromContent(raw.content);
      const clean = extractUserQuestionText(text);
      if (clean) {
        projected.push({ role: "user", text: clean });
      }
      currentAssistant = null;
      activeTool = undefined;
    } else if (raw.role === "assistant") {
      appendAssistant(raw.content);
    }
  }

  if (snapshot.partial) appendAssistant(snapshot.partial.content);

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
