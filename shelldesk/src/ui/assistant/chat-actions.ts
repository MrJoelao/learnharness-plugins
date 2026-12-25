import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { ProjectedAgentSnapshot } from "../../core/agent-messages.ts";
import type { ClassifiedFailure } from "../../core/assistant-failure.ts";

type CutResult = { ok: boolean; error?: string; snapshot?: ProjectedAgentSnapshot };

/** The slice of a rendered message that the history cuts need. */
export interface CutTarget {
  historyStart?: number;
  historyEnd?: number;
  branchButton?: HTMLButtonElement;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ChatActionsDeps {
  ctx: PluginFrontendContext;
  workspaceId: string | undefined;
  getTargetContainerId?: () => string | undefined;
  isBusy: () => boolean;
  isDisposed: () => boolean;
  getSessionId: () => string | undefined;
  hasModel: () => boolean;
  blockingFailure: () => ClassifiedFailure | null;
  rejectSend: (error: string, title?: string) => void;
  hideSendError: () => void;
  applySnapshot: (snapshot: ProjectedAgentSnapshot) => void;
  showSession: (snapshot: ProjectedAgentSnapshot) => void;
  clearSentEpisodes: () => void;
  send: (options: { override?: string }) => Promise<boolean>;
  restoreUnsentDraft: (unsent: string) => void;
  announce: (text: string) => void;
  focusComposer: () => void;
}

const BUSY_MESSAGE = "Attendi la fine della risposta.";

/** The calls that replace the chat's history: new, clear, edit, delete, branch, open and tool answers. */
export function createChatActions(deps: ChatActionsDeps) {
  const { ctx, isDisposed, getSessionId, rejectSend } = deps;

  /** Calls a session-replacing method; resolves an error message, or null when the snapshot was applied. */
  async function callForSnapshot(
    method: string,
    payload: Record<string, unknown>,
    fallback: string,
    onSnapshot: (snapshot: ProjectedAgentSnapshot) => void,
  ): Promise<string | null> {
    try {
      const result = await ctx.call<CutResult>(method, payload);
      if (isDisposed()) return null;
      if (!result.ok || !result.snapshot) return result.error || fallback;
      onSnapshot(result.snapshot);
      return null;
    } catch (error) {
      return errorText(error) || fallback;
    }
  }

  function applyAnswer(result: CutResult): boolean {
    if (result.ok && result.snapshot) {
      deps.hideSendError();
      deps.applySnapshot(result.snapshot);
      return true;
    }
    rejectSend(result.ok ? "Risposta dell’assistente non valida." : result.error || "Impossibile inviare la risposta.");
    return false;
  }

  /** Resolves true when the answer went through; false leaves the confirmation buttons to come back. */
  async function answerTool(toolCallId: string, approved: boolean): Promise<boolean> {
    const sessionId = getSessionId();
    if (!sessionId) {
      rejectSend("Sessione assistente non disponibile.");
      return false;
    }
    try {
      const result = await ctx.call<CutResult>("ai-agent-answer", {
        sessionId,
        toolCallId,
        approved,
        requestId: crypto.randomUUID(),
        containerId: deps.getTargetContainerId?.(),
        workspaceId: deps.workspaceId,
      });
      return isDisposed() ? false : applyAnswer(result);
    } catch (error) {
      if (!isDisposed()) rejectSend(errorText(error));
      return false;
    }
  }

  /** Start an empty chat; with discard the current one is deleted instead of kept in the history. */
  async function resetChat(discard: boolean): Promise<string | null> {
    if (deps.isBusy()) return BUSY_MESSAGE;
    return callForSnapshot(
      "ai-agent-reset",
      { sessionId: getSessionId(), discard },
      discard ? "Impossibile cancellare la chat." : "Impossibile creare una nuova chat.",
      deps.showSession,
    );
  }

  async function handleClearChat(): Promise<void> {
    const error = await resetChat(true);
    if (error && !isDisposed()) rejectSend(error);
  }

  async function startNewChat(): Promise<void> {
    const error = await resetChat(false);
    if (isDisposed()) return;
    if (error) {
      rejectSend(error);
      return;
    }
    deps.announce("Nuova chat.");
    deps.focusComposer();
  }

  /** Cut the history right before a user message; the view follows the shorter chat. */
  async function rewindTo(entry: CutTarget): Promise<string | null> {
    if (deps.isBusy()) return BUSY_MESSAGE;
    const sessionId = getSessionId();
    if (!sessionId || entry.historyStart === undefined) return "Questo messaggio non si può più modificare.";
    return callForSnapshot("ai-agent-rewind", { sessionId, messageCount: entry.historyStart }, "Impossibile modificare la chat.", (snapshot) => {
      deps.clearSentEpisodes();
      deps.hideSendError();
      deps.applySnapshot(snapshot);
    });
  }

  async function editFrom(entry: CutTarget, text: string): Promise<string | null> {
    const refusal = deps.hasModel() ? deps.blockingFailure()?.title : "Seleziona prima un modello AI.";
    if (refusal !== undefined) return refusal;
    const error = await rewindTo(entry);
    if (error || isDisposed()) return error;
    const sent = await deps.send({ override: text });
    // The message was already cut from the chat: whatever the agent did not take goes back to the composer.
    if (!sent && !isDisposed()) {
      deps.restoreUnsentDraft(text);
      deps.focusComposer();
    }
    return null;
  }

  async function removeFrom(entry: CutTarget): Promise<string | null> {
    const error = await rewindTo(entry);
    if (isDisposed()) return null;
    if (error) {
      rejectSend(error, "Messaggio non eliminato");
    } else {
      deps.announce("Messaggio eliminato.");
      deps.focusComposer();
    }
    return error;
  }

  async function branchFrom(entry: CutTarget): Promise<void> {
    const button = entry.branchButton;
    const sessionId = getSessionId();
    if (!button || button.getAttribute("aria-disabled") === "true" || !sessionId || entry.historyEnd === undefined) return;
    button.setAttribute("aria-disabled", "true");
    const error = await callForSnapshot("ai-agent-branch", { sessionId, messageCount: entry.historyEnd }, "Impossibile diramare la chat.", (snapshot) => {
      deps.showSession(snapshot);
      deps.announce("Chat diramata: stai scrivendo nella nuova chat.");
      deps.focusComposer();
    });
    if (error === null || isDisposed()) return;
    button.setAttribute("aria-disabled", "false");
    rejectSend(error);
  }

  async function openSavedChat(id: string): Promise<string | null> {
    if (deps.isBusy()) return BUSY_MESSAGE;
    return callForSnapshot("ai-agent-open", { sessionId: id, previousSessionId: getSessionId() }, "Impossibile aprire la chat.", deps.showSession);
  }

  return { answerTool, resetChat, handleClearChat, startNewChat, editFrom, removeFrom, branchFrom, openSavedChat };
}
