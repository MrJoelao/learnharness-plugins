import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { ProjectedPendingCommand } from "../../core/agent-messages.ts";
import { parseLabCheck, type LabCheck, type LabCheckOutcome } from "../../core/lab-checks.ts";
import { parseLabCheckOutcome, type Reply } from "../../core/learning-view.ts";
import { createLabCheckCard, type LabCheckCard } from "./lab-check-card.ts";

export interface LabCheckCardsDeps {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  workspaceId: string;
  getSessionId(): string | undefined;
  getContainerId(): string | undefined;
  answerTool(toolCallId: string, approved: boolean): Promise<void>;
}

export interface LabCheckCards {
  /** Lab check cards, shown among the messages. */
  element: HTMLElement;
  syncPending(pending: readonly ProjectedPendingCommand[]): void;
}

export function mountLabCheckCards(deps: LabCheckCardsDeps): LabCheckCards {
  const { ctx, signal, workspaceId } = deps;
  const checks = document.createElement("div");
  checks.className = "slp-learn-checks";
  const cards = new Map<string, LabCheckCard>();

  function addCheck(check: LabCheck): LabCheckCard {
    const existing = cards.get(check.id);
    if (existing) return existing;
    const card = createLabCheckCard({
      title: check.title,
      objective: check.objective,
      command: check.verificationCommand,
      hints: [check.hint],
      signal,
      run: () => ctx.call<Reply<{ outcome: LabCheckOutcome }>>("lab-check-run", {
        workspaceId,
        check,
        containerId: deps.getContainerId(),
      }),
    });
    cards.set(check.id, card);
    checks.append(card.element);
    return card;
  }

  async function loadChecks(): Promise<void> {
    const sessionId = deps.getSessionId();
    if (!sessionId) return;
    try {
      const result = await ctx.call<Reply<{ checks: unknown[] }>>("lab-check-list", { sessionId });
      if (signal.aborted || !result.ok) return;
      for (const raw of result.checks) {
        const check = parseLabCheck(raw);
        if (check) addCheck(check);
      }
    } catch {
      // Cards are an enhancement; the chat keeps working without them.
    }
  }

  function syncPending(pending: readonly ProjectedPendingCommand[]): void {
    const waiting = new Map<string, ProjectedPendingCommand>();
    for (const item of pending) {
      if (item.toolName === "verify_lab_check" && item.checkId) waiting.set(item.checkId, item);
    }
    for (const [id, card] of cards) {
      const item = waiting.get(id);
      card.setPending(item
        ? { approve: () => deps.answerTool(item.toolCallId, true), deny: () => deps.answerTool(item.toolCallId, false) }
        : null);
    }
    if ([...waiting.keys()].some((id) => !cards.has(id))) {
      void loadChecks().then(() => syncPending(pending));
    }
  }

  const unsubscribe = ctx.onNotification((event) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    if (event.topic === "lab-check-proposed" && "sessionId" in data && data.sessionId === deps.getSessionId() && "check" in data) {
      const check = parseLabCheck(data.check);
      if (check) addCheck(check);
    } else if (event.topic === "lab-check-result" && "workspaceId" in data && data.workspaceId === workspaceId && "checkId" in data && typeof data.checkId === "string" && "outcome" in data) {
      const outcome = parseLabCheckOutcome(data.outcome);
      const card = cards.get(data.checkId);
      if (!outcome || !card) return;
      card.showOutcome(outcome);
    }
  });
  signal.addEventListener("abort", () => {
    unsubscribe();
    for (const card of cards.values()) card.dispose();
    cards.clear();
  }, { once: true });

  void loadChecks();
  return { element: checks, syncPending };
}
