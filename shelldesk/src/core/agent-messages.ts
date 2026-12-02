export interface ProjectedToolCall {
  name: string;
  label: string;
}

export interface ProjectedAssistantMessage {
  role: "user" | "assistant";
  text: string;
  toolsUsed?: string[];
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
}

interface RawMessage {
  role?: unknown;
  content?: unknown;
}

export function extractUserQuestionText(rawText: string): string {
  const trimmed = rawText.trim();
  const prefix = "User question:\n";
  const body = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
  const contextMarker = body.search(/\n\n<(?:active_pdf|terminal_output)\b/);
  return (contextMarker >= 0 ? body.slice(0, contextMarker) : body).trim();
}

function extractTextFromContent(content: unknown): { text: string; toolNames: string[] } {
  if (typeof content === "string") return { text: content, toolNames: [] };
  if (!Array.isArray(content)) return { text: "", toolNames: [] };

  const textParts: string[] = [];
  const toolNames: string[] = [];
  for (const part of content as RawContentPart[]) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
      textParts.push(part.text);
    } else if (part.type === "toolCall" && typeof part.name === "string") {
      toolNames.push(part.name);
    }
  }
  return { text: textParts.join(""), toolNames };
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
      const { text, toolNames } = extractTextFromContent(raw.content);
      if (!currentAssistant) {
        currentAssistant = { role: "assistant", text: "", toolsUsed: [] };
        projected.push(currentAssistant);
      }
      if (text) {
        currentAssistant.text = currentAssistant.text
          ? `${currentAssistant.text}\n\n${text}`
          : text;
      }
      for (const name of toolNames) {
        if (!currentAssistant.toolsUsed!.includes(name)) {
          currentAssistant.toolsUsed!.push(name);
        }
        activeTool = name;
      }
    }
  }

  if (snapshot.partial) {
    const { text, toolNames } = extractTextFromContent(snapshot.partial.content);
    if (!currentAssistant) {
      currentAssistant = { role: "assistant", text: "", toolsUsed: [] };
      projected.push(currentAssistant);
    }
    if (text) {
      currentAssistant.text = currentAssistant.text
        ? `${currentAssistant.text}\n\n${text}`
        : text;
    }
    for (const name of toolNames) {
      if (!currentAssistant.toolsUsed!.includes(name)) {
        currentAssistant.toolsUsed!.push(name);
      }
      activeTool = name;
    }
  }

  if (snapshot.status !== "running") {
    activeTool = undefined;
  }

  const pendingCommands: ProjectedPendingCommand[] = snapshot.pending.map((item) => {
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
