import type {
  PluginAgentDefinition,
  PluginAgentSnapshot,
  PluginAgentTool,
  PluginBackendContext,
  PluginModelSpec,
} from "learnharness-plugin-api";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";
import { COMMAND_REJECTED_ANSWER, projectAgentSnapshot } from "../core/agent-messages.ts";
import {
  allowedAssistantToolNames,
  assistantMaxTurns,
  buildAssistantSystemInstructions,
  DEFAULT_ASSISTANT_CONTEXT_SETTINGS,
  parseAssistantContextSettings,
  resolvePedagogicalMode,
  type AssistantContextSettings,
} from "../core/assistant-settings.ts";
import { redactSensitiveText } from "../core/redact.ts";
import { clampPageSpec, type PageSpecResult } from "../core/tool-artifacts.ts";
import {
  createEnvironmentCache,
  ENV_PROBE_COMMAND,
  formatEnvironmentSnapshot,
  parseEnvironmentProbe,
  withTimeout,
  wrapEnvironmentSnapshot,
  type EnvironmentSnapshot,
} from "../core/environment-snapshot.ts";
import { condenseOutput, needsSummary } from "../core/output-summary.ts";
import { decideRetry, retryErrorMessage } from "../core/assistant-retry.ts";
import { isSafeId } from "../core/safe-id.ts";
import { buildChatHistory } from "../core/chat-history.ts";
import { createSingleFlight } from "../core/single-flight.ts";
import { classifyReadOnlyCommand, parseLabCheck, pipelineCommands } from "../core/lab-checks.ts";
import { checksWithin, isTurnCut, isUserMessageCut, toolCallIdsOf } from "../core/chat-cut.ts";
import { deleteSessionChecks, MAX_STORED_CHECKS, readSessionChecks, writeSessionChecks, type StoredLabCheck } from "./lab-check-store.ts";
import type { AssistantWorkers } from "./assistant-workers.ts";
import { getActiveConnection } from "./connection-manager.ts";
import { executeTargetCommand } from "./target-exec.ts";

const ASSISTANT_SETTINGS_FILE = "assistant-settings.json";
const AGENT_DEFINITION_PREFIX = "shelldesk-assistant-";
const MAX_WEB_FETCH_CHARS = 12_000;
const MAX_PDF_EXTRACT_CHARS = 16_000;

interface SessionRuntimeContext {
  workspaceId?: string;
  activePdfTabId?: string;
  activePdfName?: string;
  activePdfTotalPages?: number;
  containerId?: string;
}

interface AgentInitInput {
  sessionId?: unknown;
}

interface AgentSendInput {
  sessionId?: unknown;
  requestId?: unknown;
  model?: { provider?: unknown; id?: unknown };
  thinkingLevel?: unknown;
  userMessage?: unknown;
  workspaceId?: unknown;
  activePdfTabId?: unknown;
  activePdfName?: unknown;
  activePdfTotalPages?: unknown;
  containerId?: unknown;
  pedagogicalMode?: unknown;
  /** Re-run the persisted last user message instead of appending the text again. */
  resume?: unknown;
}

interface AgentAnswerInput {
  sessionId?: unknown;
  toolCallId?: unknown;
  approved?: unknown;
  requestId?: unknown;
  containerId?: unknown;
  workspaceId?: unknown;
}

interface AgentSessionInput {
  sessionId?: unknown;
}

interface AgentResetInput {
  sessionId?: unknown;
  /** Delete the current chat instead of keeping it in the history. */
  discard?: unknown;
}

interface AgentCutInput {
  sessionId?: unknown;
  /** Raw history messages to keep, from the start. */
  messageCount?: unknown;
}

interface AgentOpenInput {
  sessionId?: unknown;
  /** The chat the view is leaving. */
  previousSessionId?: unknown;
}

function isThinkingLevel(value: unknown): value is NonNullable<PluginModelSpec["thinkingLevel"]> {
  return (
    value === "off"
    || value === "minimal"
    || value === "low"
    || value === "medium"
    || value === "high"
    || value === "xhigh"
    || value === "max"
  );
}

/** Names the pages and the PDF tab a read_pdf call used, so the UI can reopen exactly that PDF. */
function pdfHeader(pages: string, tabId: string): string {
  return `[PDF pages read: ${pages}] [PDF tab: ${tabId}]\n\n`;
}

function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text }],
    details: null,
    ...(isError ? { isError: true } : {}),
  };
}

async function readSavedAssistantSettings(dataDirectory: string): Promise<AssistantContextSettings> {
  try {
    const saved: unknown = JSON.parse(await readFile(join(dataDirectory, ASSISTANT_SETTINGS_FILE), "utf8"));
    return parseAssistantContextSettings(saved) ?? DEFAULT_ASSISTANT_CONTEXT_SETTINGS;
  } catch {
    return DEFAULT_ASSISTANT_CONTEXT_SETTINGS;
  }
}

const ENVIRONMENT_WAIT_MS = 2500;

export interface AssistantDeps {
  /** Owned by the backend entry, which disposes it. */
  workers: Pick<AssistantWorkers, "summarizeLog">;
}

const labAssertionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("stdout-contains"), text: Type.String() }),
  Type.Object({ kind: Type.Literal("stdout-equals"), text: Type.String() }),
  Type.Object({ kind: Type.Literal("stdout-matches"), pattern: Type.String() }),
  Type.Object({ kind: Type.Literal("stderr-empty") }),
]);

type AssistantToolResult = ReturnType<typeof textResult>;
type RuntimeGetter = () => SessionRuntimeContext | undefined;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clipPdfText(text: string): string {
  return text.length > MAX_PDF_EXTRACT_CHARS ? `${text.slice(0, MAX_PDF_EXTRACT_CHARS)}\n... [truncated]` : text;
}

function activePdfRuntimeProblem(runtime: SessionRuntimeContext | undefined): AssistantToolResult | null {
  if (!runtime?.workspaceId || !runtime?.activePdfTabId) {
    return textResult("No active PDF is open in the current workspace.");
  }
  if (!isSafeId(runtime.workspaceId) || !isSafeId(runtime.activePdfTabId)) {
    return textResult("Invalid active PDF identifier.", true);
  }
  return null;
}

async function activePdfFileProblem(pdfPath: string): Promise<AssistantToolResult | null> {
  try {
    const info = await stat(pdfPath);
    return info.isFile() ? null : textResult("Active PDF file is not available on disk.");
  } catch {
    return textResult(
      "The active PDF is not cached on disk (local PDF persistence may be disabled in settings). Rely on the visible page text in context.",
    );
  }
}

function pageSpecProblem(
  spec: Exclude<PageSpecResult, { kind: "ok" }>,
  requested: string,
  totalPages: number | undefined,
): AssistantToolResult {
  return textResult(
    spec.kind === "invalid"
      ? `Unrecognised page spec '${spec.part}'; use e.g. 3, 5-7.`
      : `Pages ${requested} are outside this PDF (${totalPages ?? "?"} pages).`,
    true,
  );
}

async function readPdfPages(
  ctx: PluginBackendContext,
  pdfPath: string,
  tabId: string,
  requestedPages: string,
  totalPages: number | undefined,
  signal: AbortSignal | undefined,
): Promise<AssistantToolResult> {
  const spec = clampPageSpec(requestedPages, totalPages);
  if (spec.kind !== "ok") return pageSpecProblem(spec, requestedPages, totalPages);
  const pages = spec.pages;
  try {
    const clipped = clipPdfText(await ctx.documents.extractPdfText(pdfPath, { pages, signal }));
    return textResult(clipped ? `${pdfHeader(pages, tabId)}${clipped}` : `No extractable text found on pages ${pages}.`);
  } catch (error) {
    return textResult(`PDF text extraction failed: ${errorMessage(error)}`, true);
  }
}

async function askPdfQuestion(
  ctx: PluginBackendContext,
  pdfPath: string,
  tabId: string,
  question: string | undefined,
  pages: string | undefined,
  totalPages: number | undefined,
  signal: AbortSignal | undefined,
): Promise<AssistantToolResult> {
  const query = question ?? `Read and summarize pages ${pages ?? "1-5"} of this PDF.`;
  try {
    const result = await ctx.subagents.readPdf({ path: pdfPath, question: query, signal });
    const header = result.pagesRead.length ? pdfHeader(result.pagesRead.join(", "), tabId) : "";
    return textResult(`${header}${result.brief}`);
  } catch (error) {
    // Fallback to text extraction if vision subagent is unavailable
    try {
      const requested = pages ?? "1-5";
      const spec = clampPageSpec(requested, totalPages);
      if (spec.kind !== "ok") return pageSpecProblem(spec, requested, totalPages);
      const fallbackPages = spec.pages;
      const clipped = clipPdfText(await ctx.documents.extractPdfText(pdfPath, { pages: fallbackPages, signal }));
      return textResult(
        `${pdfHeader(fallbackPages, tabId)}[Fallback text extraction — vision PDF reader unavailable: ${errorMessage(error)}]\n\n${clipped}`,
      );
    } catch (fallbackError) {
      return textResult(`PDF reading failed: ${errorMessage(fallbackError)}`, true);
    }
  }
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function buildReadPdfTool(ctx: PluginBackendContext, getRuntimeContext: RuntimeGetter): PluginAgentTool {
  return {
    name: "read_pdf",
    description:
      "Read or ask a question about the currently open PDF document beyond the visible page. " +
      "Provide `question` to use the visual PDF reader subagent (best for diagrams, formulas, or full-document questions), " +
      "or `pages` (e.g. '1-3' or '5,8') to extract raw text from specific pages.",
    parameters: Type.Object({
      question: Type.Optional(Type.String({ description: "Specific question to answer using the PDF." })),
      pages: Type.Optional(Type.String({ description: "1-based page numbers or ranges, e.g. '1-3' or '5,7'." })),
    }),
    execute: async (_toolCallId, rawArgs, signal) => {
      const args = (rawArgs ?? {}) as { question?: unknown; pages?: unknown };
      const runtime = getRuntimeContext();
      const runtimeProblem = activePdfRuntimeProblem(runtime);
      if (runtimeProblem || !runtime?.workspaceId || !runtime.activePdfTabId) return runtimeProblem ?? textResult("No active PDF is open in the current workspace.");
      const tabId = runtime.activePdfTabId;
      const pdfPath = join(ctx.dataDirectory, "pdf-cache", runtime.workspaceId, `${tabId}.pdf`);
      const fileProblem = await activePdfFileProblem(pdfPath);
      if (fileProblem) return fileProblem;

      const pages = trimmedString(args.pages);
      const question = trimmedString(args.question);
      return pages && !question
        ? readPdfPages(ctx, pdfPath, tabId, pages, runtime.activePdfTotalPages, signal)
        : askPdfQuestion(ctx, pdfPath, tabId, question, pages, runtime.activePdfTotalPages, signal);
    },
  };
}

function searchCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(10, Math.max(1, Math.round(value))) : 5;
}

async function runWebSearch(ctx: PluginBackendContext, query: string, count: number, signal: AbortSignal | undefined): Promise<AssistantToolResult> {
  try {
    const hits = await ctx.web.search(query, count, { signal });
    if (hits.length === 0) return textResult("No search results found.");
    return textResult(
      hits.map((hit, idx) => `${idx + 1}. ${hit.title}\n   URL: ${hit.url}\n   ${hit.snippet}`).join("\n\n"),
    );
  } catch (error) {
    return textResult(`Web search failed: ${errorMessage(error)}`, true);
  }
}

function buildWebSearchTool(ctx: PluginBackendContext): PluginAgentTool {
  return {
    name: "web_search",
    description: "Search the web using the search engine configured in LearnHarness when local PDF/terminal context is insufficient.",
    parameters: Type.Object({
      query: Type.String({ description: "Search query." }),
      count: Type.Optional(Type.Number({ description: "Maximum number of results (1-10)." })),
    }),
    execute: async (_toolCallId, rawArgs, signal) => {
      const args = (rawArgs ?? {}) as { query?: unknown; count?: unknown };
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return textResult("Search query cannot be empty.", true);
      if (!ctx.web.status().available) {
        return textResult("Web search is not available: no search engine is configured in LearnHarness settings.");
      }
      return runWebSearch(ctx, query, searchCount(args.count), signal);
    },
  };
}

function buildWebFetchTool(ctx: PluginBackendContext): PluginAgentTool {
  return {
    name: "web_fetch",
    description: "Fetch and extract readable text from a public HTTP/HTTPS URL.",
    parameters: Type.Object({
      url: Type.String({ description: "The HTTP/HTTPS URL to fetch." }),
    }),
    execute: async (_toolCallId, rawArgs, signal) => {
      const args = (rawArgs ?? {}) as { url?: unknown };
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (!url) return textResult("URL cannot be empty.", true);
      try {
        const content = await ctx.web.fetch(url, { signal });
        const clipped = content.length > MAX_WEB_FETCH_CHARS
          ? `${content.slice(0, MAX_WEB_FETCH_CHARS)}\n... [truncated]`
          : content;
        return textResult(clipped || "Page returned empty content.");
      } catch (error) {
        return textResult(`Web fetch failed: ${errorMessage(error)}`, true);
      }
    },
  };
}

async function runExecCommand(
  ctx: PluginBackendContext,
  getRuntimeContext: RuntimeGetter,
  condenseExecOutput: (body: string, signal?: AbortSignal) => Promise<string>,
  rawArgs: unknown,
  signal: AbortSignal | undefined,
): Promise<AssistantToolResult> {
  const args = (rawArgs ?? {}) as { command?: unknown };
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) return textResult("Command cannot be empty.", true);
  const runtime = getRuntimeContext();
  if (!runtime?.workspaceId) {
    return textResult("Workspace non identificato: il comando non è stato eseguito.", true);
  }
  const result = await executeTargetCommand(ctx.dataDirectory, command, {
    containerId: runtime.containerId,
    workspaceId: runtime.workspaceId,
    signal,
  });
  const output: string[] = [];
  if (result.stdout) output.push(`STDOUT:\n${result.stdout}`);
  if (result.stderr) output.push(`STDERR:\n${result.stderr}`);
  if (result.error && !result.ok) output.push(`Error: ${result.error}`);
  const parts = [
    `Target: ${result.target ?? "unknown"}`,
    `Exit code: ${result.exitCode}`,
    await condenseExecOutput(output.join("\n\n"), signal),
  ].filter(Boolean);
  return textResult(parts.join("\n\n"), !result.ok && result.exitCode === -1);
}

function buildConfirmedExecCommandTool(): PluginAgentTool {
  return {
    name: "exec_command",
    kind: "input",
    description:
      "Propose a shell command to execute on the active Docker container or SSH host. " +
      "The user will be prompted to approve or reject the command before execution.",
    parameters: Type.Object({
      command: Type.String({ description: "The shell command to run inside the active target." }),
      reason: Type.String({ description: "Brief explanation of why this command is needed." }),
    }),
  };
}

function buildServerExecCommandTool(
  ctx: PluginBackendContext,
  getRuntimeContext: RuntimeGetter,
  condenseExecOutput: (body: string, signal?: AbortSignal) => Promise<string>,
): PluginAgentTool {
  return {
    name: "exec_command",
    kind: "server",
    description:
      "Execute a non-interactive shell command on the active Docker container or SSH host and return stdout, stderr, and exit code.",
    parameters: Type.Object({
      command: Type.String({ description: "The shell command to run inside the active target." }),
      reason: Type.Optional(Type.String({ description: "Brief explanation of why this command is needed." })),
    }),
    execute: (_toolCallId, rawArgs, signal) => runExecCommand(ctx, getRuntimeContext, condenseExecOutput, rawArgs, signal),
  };
}

interface LabCheckToolDeps {
  getRuntimeContext: RuntimeGetter;
  getSessionId: () => string | undefined;
  environmentKey: (runtime: SessionRuntimeContext | undefined) => string | null;
  environmentSnapshots: { get(key: string): EnvironmentSnapshot | null | undefined; delete(key: string): unknown };
  checksOf: (sessionId: string) => Promise<Map<string, StoredLabCheck>>;
  forgottenSessions: ReadonlySet<string>;
}

/** Why a proposed check cannot be shown, or null when it can. Drops the cached snapshot when it lists a missing tool. */
function labCheckProblem(check: NonNullable<ReturnType<typeof parseLabCheck>>, deps: LabCheckToolDeps): AssistantToolResult | null {
  const verdict = classifyReadOnlyCommand(check.verificationCommand);
  if (verdict.kind === "rejected") {
    return textResult(`Lab check rejected: verificationCommand is not read-only (${verdict.reason}). Propose a read-only inspection command instead.`, true);
  }
  const key = deps.environmentKey(deps.getRuntimeContext());
  const snapshot = key ? deps.environmentSnapshots.get(key) : undefined;
  const unavailable = snapshot ? pipelineCommands(check.verificationCommand).filter((tool) => snapshot.missing.includes(tool)) : [];
  if (key && snapshot && unavailable.length > 0) {
    // The tool may be installed later: the next send probes again.
    deps.environmentSnapshots.delete(key);
    return textResult(
      `Lab check rejected: tools missing on the target: ${unavailable.join(", ")} (all known missing: ${snapshot.missing.join(", ")}). ` +
        "Propose the check again with a tool that is available there.",
      true,
    );
  }
  return null;
}

async function storeLabCheck(
  ctx: PluginBackendContext,
  deps: LabCheckToolDeps,
  check: NonNullable<ReturnType<typeof parseLabCheck>>,
  toolCallId: string,
): Promise<AssistantToolResult> {
  const sessionId = deps.getSessionId();
  if (!sessionId) return textResult("No active assistant session.", true);
  const checks = await deps.checksOf(sessionId);
  if (deps.forgottenSessions.has(sessionId)) return textResult("The session was reset; the lab check was not saved.", true);
  checks.delete(check.id);
  checks.set(check.id, { check, toolCallId });
  while (checks.size > MAX_STORED_CHECKS) {
    const oldest = checks.keys().next();
    if (oldest.done) break;
    checks.delete(oldest.value);
  }
  await writeSessionChecks(ctx.dataDirectory, sessionId, [...checks.values()]);
  if (!ctx.signal.aborted) ctx.events.emit("lab-check-proposed", { sessionId, toolCallId, check });
  return textResult(`Lab check "${check.title}" (id: ${check.id}) is shown to the student as a card. Do not reveal the solution.`);
}

function buildProposeLabCheckTool(ctx: PluginBackendContext, deps: LabCheckToolDeps): PluginAgentTool {
  return {
    name: "propose_lab_check",
    kind: "server",
    description:
      "Show the student a practical check as a card. You never run it: the student runs it from the card and the outcome arrives as their next message. " +
      "`verificationCommand` must be one read-only inspection command (test, ls, stat, grep, getent, ss, ...), without redirection, `;`, `&&` or `$()`. " +
      "Use only tools present on the target: the environment snapshot lists the missing ones, and a check using one is refused. " +
      "`hint` guides without giving the fix.",
    parameters: Type.Object({
      id: Type.String({ description: "Short slug, e.g. 'script-executable'." }),
      title: Type.String(),
      objective: Type.String({ description: "What must work, in the student's language; never how to fix it." }),
      hint: Type.String({ description: "Shown only after a failed check; never the solution." }),
      verificationCommand: Type.String(),
      expectedExitCode: Type.Optional(Type.Integer({ minimum: 0, maximum: 255 })),
      assertions: Type.Optional(
        Type.Array(labAssertionSchema, { maxItems: 4, description: "stdout-matches patterns may not quantify groups." }),
      ),
    }),
    execute: async (toolCallId, rawArgs) => {
      const check = parseLabCheck(rawArgs);
      if (!check) return textResult("Invalid lab check: id, title, objective, hint and verificationCommand are required and must be short.", true);
      return labCheckProblem(check, deps) ?? storeLabCheck(ctx, deps, check, toolCallId);
    },
  };
}

export function registerAssistantHandlers(ctx: PluginBackendContext, { workers }: AssistantDeps): () => void {
  const sessionContexts = new Map<string, SessionRuntimeContext>();
  const subscriptions = new Map<string, () => void>();
  /** One definition per session: re-registering it can only ever cancel that session's own run. */
  const definitions = new Map<string, { signature: string; unregister: () => void }>();

  const owners = new Map<string, string>();
  /** Lab checks proposed in each session, by check id; mirrored on disk and loaded lazily. */
  const sessionChecks = new Map<string, Map<string, StoredLabCheck>>();
  async function checksOf(sessionId: string): Promise<Map<string, StoredLabCheck>> {
    const cached = sessionChecks.get(sessionId);
    if (cached) return cached;
    const loaded = new Map((await readSessionChecks(ctx.dataDirectory, sessionId)).map((entry) => [entry.check.id, entry]));
    return sessionChecks.get(sessionId) ?? (sessionChecks.set(sessionId, loaded), loaded);
  }
  /** Sessions reset or forgotten: a `propose_lab_check` still in flight must not resurrect their file. */
  const forgottenSessions = new Set<string>();
  function forgetChecks(sessionId: string): Promise<void> {
    forgottenSessions.add(sessionId);
    sessionChecks.delete(sessionId);
    return deleteSessionChecks(ctx.dataDirectory, sessionId);
  }
  const RETIRED_TOOL_ANSWER = "This tool is retired: the student now runs lab checks from the card.";
  const retiringCalls = new Set<string>();
  /** Answers pending items of tools that no longer exist, so a persisted session does not stay stuck. */
  async function retireStalePending(snapshot: PluginAgentSnapshot): Promise<PluginAgentSnapshot> {
    let current = snapshot;
    for (const item of snapshot.pending) {
      if (item.toolName === "exec_command" || retiringCalls.has(item.toolCallId)) continue;
      retiringCalls.add(item.toolCallId);
      try {
        current = await ctx.agents.answer(snapshot.id, item.toolCallId, RETIRED_TOOL_ANSWER, {
          requestId: `retired-${randomUUID()}`,
          purpose: "user",
        });
      } catch (error) {
        retiringCalls.delete(item.toolCallId);
        console.debug("[shelldesk] retired pending answer failed", error);
      }
    }
    return current;
  }
  /** Last snapshot injected per definition, so a re-init does not drop it and re-register. */
  const definitionEnvironments = new Map<string, string | null>();
  /** Snapshot per (workspace, profile, container); a failed probe is cached briefly, then retried. */
  const environmentSnapshots = createEnvironmentCache<EnvironmentSnapshot>();
  const probeOnce = createSingleFlight<string, EnvironmentSnapshot | null>();

  async function condenseExecOutput(body: string, signal?: AbortSignal): Promise<string> {
    if (!needsSummary(body)) return body;
    return condenseOutput(body, await workers.summarizeLog(redactSensitiveText(body), signal));
  }

  function environmentKey(runtime: SessionRuntimeContext | undefined): string | null {
    const active = getActiveConnection(runtime?.workspaceId);
    if (!runtime?.workspaceId || !active) return null;
    return JSON.stringify([runtime.workspaceId, active.profile.id, runtime.containerId ?? null]);
  }

  async function environmentSnapshotFor(runtime: SessionRuntimeContext | undefined, signal?: AbortSignal): Promise<string | null> {
    const snapshot = await probeEnvironment(runtime, signal);
    return snapshot ? formatEnvironmentSnapshot(snapshot) || null : null;
  }

  async function probeEnvironment(runtime: SessionRuntimeContext | undefined, signal?: AbortSignal): Promise<EnvironmentSnapshot | null> {
    const key = environmentKey(runtime);
    if (!runtime || !key) return null;
    const cached = environmentSnapshots.get(key);
    if (cached !== undefined) return cached;
    return probeOnce(key, async () => {
      let snapshot: EnvironmentSnapshot | null = null;
      try {
        const result = await executeTargetCommand(ctx.dataDirectory, ENV_PROBE_COMMAND, {
          containerId: runtime.containerId,
          workspaceId: runtime.workspaceId,
          signal,
        });
        if (result.stdout) {
          const redacted = redactSensitiveText(result.stdout);
          snapshot = parseEnvironmentProbe(redacted);
        }
      } catch (error) {
        console.debug("[shelldesk] environment probe failed", error);
      }
      environmentSnapshots.set(key, snapshot);
      return snapshot;
    });
  }

  function unregisterDefinition(definitionId: string): void {
    definitions.get(definitionId)?.unregister();
    definitions.delete(definitionId);
  }

  function releaseDefinition(definitionId: string): void {
    unregisterDefinition(definitionId);
    definitionEnvironments.delete(definitionId);
    owners.delete(definitionId);
  }

  function sessionDefinitionId(sessionId: string): string | undefined {
    try {
      const { definitionId } = ctx.agents.get(sessionId);
      return definitionId.startsWith(AGENT_DEFINITION_PREFIX) ? definitionId : undefined;
    } catch {
      return undefined;
    }
  }

  function subscribeSession(sessionId: string): void {
    if (subscriptions.has(sessionId)) return;
    try {
      const unsubscribe = ctx.agents.subscribe(sessionId, (snapshot: PluginAgentSnapshot) => {
        if (ctx.signal.aborted) return;
        ctx.events.emit("ai-agent-snapshot", projectAgentSnapshot(snapshot));
        if (snapshot.pending.some((item) => item.toolName !== "exec_command")) void retireStalePending(snapshot);
      });
      subscriptions.set(sessionId, unsubscribe);
    } catch {
      // Ignore subscribe errors for missing sessions
    }
  }

  function unsubscribeSession(sessionId: string): void {
    const unsub = subscriptions.get(sessionId);
    if (unsub) {
      unsub();
      subscriptions.delete(sessionId);
    }
  }

  function buildTools(
    settings: AssistantContextSettings,
    getRuntimeContext: () => SessionRuntimeContext | undefined,
    getSessionId: () => string | undefined,
  ): PluginAgentTool[] {
    const execCommandTool = settings.permissionMode === "confirm_commands"
      ? buildConfirmedExecCommandTool()
      : buildServerExecCommandTool(ctx, getRuntimeContext, condenseExecOutput);
    const proposeLabCheckTool = buildProposeLabCheckTool(ctx, {
      getRuntimeContext,
      getSessionId,
      environmentKey,
      environmentSnapshots,
      checksOf,
      forgottenSessions,
    });
    const allowed = new Set(allowedAssistantToolNames(settings.permissionMode));
    return [buildReadPdfTool(ctx, getRuntimeContext), buildWebSearchTool(ctx), buildWebFetchTool(ctx), proposeLabCheckTool, execCommandTool]
      .filter((tool) => allowed.has(tool.name));
  }

  async function ensureDefinition(options: {
    definitionId: string;
    sessionId?: string;
    model?: PluginModelSpec;
    settings?: AssistantContextSettings;
    pedagogicalMode?: unknown;
    environment?: string | null;
  }): Promise<void> {
    let model = options.model;
    if (!model) {
      const catalog = await ctx.inference.catalog().catch(() => null);
      const fallback = catalog?.defaults?.model ?? catalog?.models[0];
      model = fallback
        ? { provider: fallback.provider, id: fallback.id }
        : { provider: "openai", id: "gpt-4o-mini" };
    }

    const savedSettings = options.settings ?? (await readSavedAssistantSettings(ctx.dataDirectory));
    const settings = { ...savedSettings, pedagogicalMode: resolvePedagogicalMode(options.pedagogicalMode, savedSettings.pedagogicalMode) };
    if (options.sessionId) owners.set(options.definitionId, options.sessionId);
    const getSessionId = () => owners.get(options.definitionId);
    const getRuntimeContext = () => {
      const owner = getSessionId();
      return owner ? sessionContexts.get(owner) : undefined;
    };
    const runtime = getRuntimeContext();
    const webStatus = ctx.web.status();

    const instructions = buildAssistantSystemInstructions(settings.systemPrompt, settings.permissionMode, settings.pedagogicalMode, {
      hasPdf: Boolean(runtime?.activePdfTabId),
      hasTarget: Boolean(getActiveConnection(runtime?.workspaceId)),
      webEnabled: webStatus.available,
    });
    if (options.environment !== undefined) definitionEnvironments.set(options.definitionId, options.environment);
    const environment = definitionEnvironments.get(options.definitionId);
    const instructionsWithEnvironment = environment
      ? `${instructions}\n${wrapEnvironmentSnapshot(environment)}`
      : instructions;

    const signature = JSON.stringify({ model, permissionMode: settings.permissionMode, pedagogicalMode: settings.pedagogicalMode, instructions: instructionsWithEnvironment });
    const registered = definitions.get(options.definitionId);
    if (registered?.signature === signature) return;

    // Replacing the definition cancels its active run.
    if (registered && options.sessionId) {
      try {
        if (ctx.agents.get(options.sessionId).status === "running") return;
      } catch {
        // Session may not exist yet
      }
    }
    unregisterDefinition(options.definitionId);

    const definition: PluginAgentDefinition = {
      id: options.definitionId,
      instructions: instructionsWithEnvironment,
      model,
      tools: buildTools(settings, getRuntimeContext, getSessionId),
      maxTurns: assistantMaxTurns(settings.permissionMode),
    };
    definitions.set(options.definitionId, { signature, unregister: ctx.agents.register(definition) });
  }

  function isOwnSession(snapshot: PluginAgentSnapshot): boolean {
    return snapshot.definitionId.startsWith(AGENT_DEFINITION_PREFIX);
  }

  /** Reattach a saved chat, or null when it is gone or belongs to someone else. */
  async function resumeSession(sessionId: string): Promise<PluginAgentSnapshot | null> {
    try {
      const existing = ctx.agents.get(sessionId);
      if (!isOwnSession(existing)) return null;
      await ensureDefinition({ definitionId: existing.definitionId, sessionId: existing.id });
      return await retireStalePending(existing);
    } catch {
      return null;
    }
  }

  function detachSession(sessionId: string): void {
    const definitionId = sessionDefinitionId(sessionId);
    try {
      ctx.agents.abort(sessionId);
    } catch {
      // Ignore missing session
    }
    unsubscribeSession(sessionId);
    sessionContexts.delete(sessionId);
    if (definitionId) releaseDefinition(definitionId);
  }

  /** Stop using a chat but keep it in the history; a chat nobody wrote in is not worth keeping. */
  async function leaveSession(sessionId: string): Promise<void> {
    let blank = false;
    try {
      blank = ctx.agents.get(sessionId).messages.length === 0;
    } catch {
      // Ignore missing session
    }
    if (!blank) {
      detachSession(sessionId);
      return;
    }
    // An empty chat left on disk is only clutter, never worth failing a new chat over.
    await deleteSession(sessionId).catch(() => detachSession(sessionId));
  }

  async function deleteSession(sessionId: string): Promise<void> {
    if (typeof ctx.agents.delete !== "function") throw new Error("Aggiorna LearnHarness per poter eliminare le chat.");
    detachSession(sessionId);
    await forgetChecks(sessionId);
    try {
      ctx.agents.delete(sessionId);
    } catch (error) {
      if (!/not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }

  /** Keep only the lab checks whose proposing call is still in the history of `to`. */
  async function carryChecks(from: string, to: string, messages: readonly unknown[], keepUnplaced: boolean): Promise<void> {
    const kept = checksWithin([...(await checksOf(from)).values()], toolCallIdsOf(messages), keepUnplaced);
    if (from === to && kept.length === sessionChecks.get(from)?.size) return;
    sessionChecks.set(to, new Map(kept.map((entry) => [entry.check.id, entry])));
    if (kept.length > 0) await writeSessionChecks(ctx.dataDirectory, to, kept);
    else await deleteSessionChecks(ctx.dataDirectory, to);
  }

  /** The saved chat a cut applies to, or the reason it cannot be cut now. */
  function cuttableSession(input: AgentCutInput, method: "fork" | "rewind"): { snapshot: PluginAgentSnapshot; count: number } | { error: string } {
    if (typeof ctx.agents[method] !== "function") return { error: "Aggiorna LearnHarness per usare questa funzione." };
    if (!isSafeId(input.sessionId) || typeof input.messageCount !== "number") return { error: "Messaggio non valido." };
    let snapshot: PluginAgentSnapshot;
    try {
      snapshot = ctx.agents.get(input.sessionId);
    } catch {
      return { error: "Questa chat non esiste più." };
    }
    if (!isOwnSession(snapshot)) return { error: "Chat non valida." };
    if (snapshot.status === "running") return { error: "Attendi che l’assistente finisca di rispondere." };
    return { snapshot, count: input.messageCount };
  }

  async function createSession(): Promise<PluginAgentSnapshot> {
    const definitionId = `${AGENT_DEFINITION_PREFIX}${randomUUID()}`;
    await ensureDefinition({ definitionId });
    try {
      const snapshot = ctx.agents.create(definitionId);
      owners.set(definitionId, snapshot.id);
      return snapshot;
    } catch (error) {
      releaseDefinition(definitionId);
      throw error;
    }
  }

  const handles = [
    ctx.handle("assistant-get-context-settings", async () => {
      return readSavedAssistantSettings(ctx.dataDirectory);
    }),
    ctx.handle("assistant-save-context-settings", async (raw) => {
      const settings = parseAssistantContextSettings(raw);
      if (!settings) return { ok: false, error: "Impostazioni assistente non valide." };
      await mkdir(ctx.dataDirectory, { recursive: true });
      await writeFile(join(ctx.dataDirectory, ASSISTANT_SETTINGS_FILE), JSON.stringify(settings, null, 2), "utf8");
      return { ok: true };
    }),
    ctx.handle("ai-get-model-catalog", () => ctx.inference.catalog()),

    ctx.handle("ai-agent-init", async (raw) => {
      const input = (raw ?? {}) as AgentInitInput;
      let snapshot = typeof input.sessionId === "string" && input.sessionId.trim() ? await resumeSession(input.sessionId) : null;
      snapshot ??= await createSession();
      subscribeSession(snapshot.id);
      return { ok: true, snapshot: projectAgentSnapshot(snapshot) };
    }),

    ctx.handle("ai-agent-history", () => {
      try {
        return { ok: true, entries: buildChatHistory(ctx.agents.list().filter(isOwnSession)) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),

    ctx.handle("ai-agent-open", async (raw) => {
      const input = (raw ?? {}) as AgentOpenInput;
      if (!isSafeId(input.sessionId)) return { ok: false, error: "Chat non valida." };
      const snapshot = await resumeSession(input.sessionId);
      if (!snapshot) return { ok: false, error: "Questa chat non esiste più." };
      if (isSafeId(input.previousSessionId) && input.previousSessionId !== input.sessionId) {
        await leaveSession(input.previousSessionId);
      }
      subscribeSession(snapshot.id);
      return { ok: true, snapshot: projectAgentSnapshot(snapshot) };
    }),

    ctx.handle("ai-agent-delete", async (raw) => {
      const input = (raw ?? {}) as AgentSessionInput;
      if (!isSafeId(input.sessionId)) return { ok: false, error: "Chat non valida." };
      try {
        await deleteSession(input.sessionId);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),

    ctx.handle("ai-agent-branch", async (raw) => {
      const target = cuttableSession((raw ?? {}) as AgentCutInput, "fork");
      if ("error" in target) return { ok: false, error: target.error };
      const { snapshot: source, count } = target;
      if (!isTurnCut(source.messages, count)) return { ok: false, error: "Non si può diramare da questo messaggio." };
      const definitionId = `${AGENT_DEFINITION_PREFIX}${randomUUID()}`;
      let branch: PluginAgentSnapshot;
      try {
        await ensureDefinition({ definitionId });
        branch = ctx.agents.fork(source.id, { definitionId, messageCount: count });
      } catch (error) {
        releaseDefinition(definitionId);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      owners.set(definitionId, branch.id);
      await carryChecks(source.id, branch.id, branch.messages, false);
      await leaveSession(source.id);
      subscribeSession(branch.id);
      return { ok: true, snapshot: projectAgentSnapshot(branch) };
    }),

    ctx.handle("ai-agent-rewind", async (raw) => {
      const target = cuttableSession((raw ?? {}) as AgentCutInput, "rewind");
      if ("error" in target) return { ok: false, error: target.error };
      const { snapshot: current, count } = target;
      if (!isUserMessageCut(current.messages, count)) return { ok: false, error: "Questo messaggio non si può più modificare." };
      try {
        const rewound = ctx.agents.rewind(current.id, count);
        await carryChecks(current.id, current.id, rewound.messages, true);
        subscribeSession(current.id);
        return { ok: true, snapshot: projectAgentSnapshot(rewound) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),

    ctx.handle("ai-agent-send", async (raw) => {
      const input = (raw ?? {}) as AgentSendInput;
      if (typeof input.sessionId !== "string" || !input.sessionId.trim()) {
        return { ok: false, error: "Sessione assistente non valida." };
      }
      if (typeof input.requestId !== "string" || !/^[\w-]{1,100}$/.test(input.requestId)) {
        return { ok: false, error: "Richiesta assistente non valida." };
      }
      if (!input.model || typeof input.model.provider !== "string" || typeof input.model.id !== "string") {
        return { ok: false, error: "Seleziona prima un modello AI nel catalogo dell’app." };
      }
      if (typeof input.userMessage !== "string" || !input.userMessage.trim() || input.userMessage.length > 40_000) {
        return { ok: false, error: "Il messaggio per l’assistente è vuoto o supera il limite consentito." };
      }

      const definitionId = sessionDefinitionId(input.sessionId);
      if (!definitionId) return { ok: false, error: "Sessione assistente non valida." };
      const retry = input.resume === true ? decideRetry(ctx.agents.get(input.sessionId)) : null;
      if (retry?.action === "error") {
        return { ok: false, error: retryErrorMessage(retry.reason), reason: retry.reason };
      }
      const previousContext = sessionContexts.get(input.sessionId);
      sessionContexts.set(input.sessionId, {
        workspaceId: isSafeId(input.workspaceId) ? input.workspaceId : undefined,
        activePdfTabId: isSafeId(input.activePdfTabId) ? input.activePdfTabId : undefined,
        activePdfName: typeof input.activePdfName === "string" ? input.activePdfName : undefined,
        activePdfTotalPages: Number.isSafeInteger(input.activePdfTotalPages) && (input.activePdfTotalPages as number) > 0 ? (input.activePdfTotalPages as number) : undefined,
        containerId: typeof input.containerId === "string" && input.containerId.trim() ? input.containerId.trim() : undefined,
      });

      const model: PluginModelSpec = {
        provider: input.model.provider,
        id: input.model.id,
        ...(isThinkingLevel(input.thinkingLevel) ? { thinkingLevel: input.thinkingLevel } : {}),
      };

      const environment = await withTimeout(environmentSnapshotFor(sessionContexts.get(input.sessionId)), ENVIRONMENT_WAIT_MS, undefined).catch(() => null);
      await ensureDefinition({ definitionId, sessionId: input.sessionId, model, environment, pedagogicalMode: input.pedagogicalMode });
      subscribeSession(input.sessionId);

      try {
        if (retry?.action === "run") {
          if (previousContext) sessionContexts.set(input.sessionId, previousContext);
          const resumed = await ctx.agents.run(input.sessionId, { requestId: input.requestId, purpose: "user" });
          return { ok: true, snapshot: projectAgentSnapshot(resumed) };
        }
        // The failed run committed an assistant message: the SDK cannot drop it, so the full prompt is sent again as a new user turn.
        const snapshot = await ctx.agents.send(input.sessionId, input.userMessage, {
          requestId: input.requestId,
          purpose: "user",
        });
        return { ok: true, snapshot: projectAgentSnapshot(snapshot) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),

    ctx.handle("ai-agent-answer", async (raw) => {
      const input = (raw ?? {}) as AgentAnswerInput;
      if (
        typeof input.sessionId !== "string"
        || typeof input.toolCallId !== "string"
        || typeof input.requestId !== "string"
        || typeof input.approved !== "boolean"
      ) {
        return { ok: false, error: "Parametri di conferma non validi." };
      }

      let current: PluginAgentSnapshot;
      try {
        current = ctx.agents.get(input.sessionId);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }

      const pendingItem = current.pending.find((item) => item.toolCallId === input.toolCallId);
      if (!pendingItem) {
        return { ok: false, error: "Richiesta di conferma non più attiva." };
      }

      const runtime = sessionContexts.get(input.sessionId);
      const workspaceId = runtime?.workspaceId ?? (isSafeId(input.workspaceId) ? input.workspaceId : undefined);
      const containerId = typeof input.containerId === "string" && input.containerId.trim()
        ? input.containerId.trim()
        : runtime?.containerId;
      const pendingArgs: unknown = pendingItem.input;
      const argOf = (key: string): string => {
        const value: unknown = typeof pendingArgs === "object" && pendingArgs !== null ? Reflect.get(pendingArgs, key) : undefined;
        return typeof value === "string" ? value.trim() : "";
      };

      let answerText: string;
      switch (pendingItem.toolName) {
        case "exec_command": {
          if (!input.approved) {
            answerText = COMMAND_REJECTED_ANSWER;
            break;
          }
          if (!workspaceId) {
            return { ok: false, error: "Workspace non identificato: il comando non è stato eseguito." };
          }
          const result = await executeTargetCommand(ctx.dataDirectory, argOf("command"), { containerId, workspaceId });
          const output: string[] = [];
          if (result.stdout) output.push(`STDOUT:\n${result.stdout}`);
          if (result.stderr) output.push(`STDERR:\n${result.stderr}`);
          if (result.error && !result.ok) output.push(`Error: ${result.error}`);
          answerText = [
            `Approved by user. Target: ${result.target ?? "unknown"}`,
            `Exit code: ${result.exitCode}`,
            await condenseExecOutput(output.join("\n\n")),
          ].filter(Boolean).join("\n\n");
          break;
        }
        default:
          return { ok: false, error: "Richiesta di conferma non supportata." };
      }

      try {
        const snapshot = await ctx.agents.answer(input.sessionId, input.toolCallId, answerText, {
          requestId: input.requestId,
          purpose: "user",
        });
        return { ok: true, snapshot: projectAgentSnapshot(snapshot) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),

    ctx.handle("lab-check-list", async (raw) => {
      const sessionId: unknown = typeof raw === "object" && raw !== null ? Reflect.get(raw, "sessionId") : undefined;
      if (!isSafeId(sessionId)) return { ok: false, error: "Sessione assistente non valida." };
      const entries = [...(await checksOf(sessionId)).values()];
      return { ok: true, checks: entries.map((entry) => entry.check), toolCallIds: Object.fromEntries(entries.flatMap((entry) => (entry.toolCallId ? [[entry.check.id, entry.toolCallId]] : []))) };
    }),

    ctx.handle("ai-agent-abort", (raw) => {
      const input = (raw ?? {}) as AgentSessionInput;
      if (typeof input.sessionId === "string" && input.sessionId.trim()) {
        try {
          ctx.agents.abort(input.sessionId);
        } catch {
          // Ignore missing session
        }
      }
      return { ok: true };
    }),

    ctx.handle("ai-agent-reset", async (raw) => {
      const input = (raw ?? {}) as AgentResetInput;
      if (isSafeId(input.sessionId)) {
        if (input.discard === true) await deleteSession(input.sessionId);
        else await leaveSession(input.sessionId);
      }
      const snapshot = await createSession();
      subscribeSession(snapshot.id);
      return { ok: true, snapshot: projectAgentSnapshot(snapshot) };
    }),
  ];

  return () => {
    for (const unsub of subscriptions.values()) unsub();
    subscriptions.clear();
    sessionContexts.clear();
    sessionChecks.clear();
    for (const definitionId of [...definitions.keys()]) releaseDefinition(definitionId);
    for (const unregister of handles) unregister();
    environmentSnapshots.clear();
  };
}
