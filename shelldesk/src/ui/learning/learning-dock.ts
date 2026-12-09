import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { ProjectedPendingCommand } from "../../core/agent-messages.ts";
import { parseLabCheck, type LabCheck, type LabCheckOutcome } from "../../core/lab-checks.ts";
import { PROPOSE_LAB_CHECK_PROMPT, parseLabCheckOutcome, type Reply } from "../../core/learning-view.ts";
import { mountFlashcardsPanel } from "./flashcards-panel.ts";
import { pillButton } from "./dom.ts";
import { createLabCheckCard, type LabCheckCard } from "./lab-check-card.ts";
import { mountLabPicker, type LabHost } from "./lab-picker.ts";
import { mountProfileSection } from "./profile-section.ts";

export interface LearningDockDeps {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  workspaceId: string;
  labHost?: LabHost;
  getSessionId(): string | undefined;
  getContainerId(): string | undefined;
  sendPrompt(prompt: string): Promise<boolean>;
  answerTool(toolCallId: string, approved: boolean): Promise<void>;
}

export interface LearningDock {
  /** Collapsible sections and actions, shown under the messages. */
  dock: HTMLElement;
  /** Lab check cards, shown among the messages. */
  checks: HTMLElement;
  syncPending(pending: readonly ProjectedPendingCommand[]): void;
  loadChecks(): Promise<void>;
}

export function mountLearningDock(deps: LearningDockDeps): LearningDock {
  const { ctx, signal, workspaceId } = deps;
  const dock = document.createElement("div");
  dock.className = "slp-learn-dock lh-no-drag";
  const checks = document.createElement("div");
  checks.className = "slp-learn-checks";
  const cards = new Map<string, LabCheckCard>();

  const flashcards = mountFlashcardsPanel(ctx, signal, workspaceId);

  const offer = document.createElement("div");
  offer.className = "lh-pill slp-learn-offer";
  offer.hidden = true;
  offer.setAttribute("role", "status");
  const offerLabel = document.createElement("button");
  offerLabel.type = "button";
  offerLabel.className = "slp-learn-offer-label";
  offerLabel.textContent = "Verifica superata · Crea flashcard";
  const offerClose = document.createElement("button");
  offerClose.type = "button";
  offerClose.className = "slp-learn-offer-close";
  offerClose.setAttribute("aria-label", "Nascondi proposta flashcard");
  offerClose.textContent = "×";
  offer.append(offerLabel, offerClose);
  let offered: LabCheck | null = null;
  offerLabel.addEventListener("click", () => {
    const check = offered;
    offer.hidden = true;
    offered = null;
    if (check) void flashcards.propose({ kind: "lab-check-passed", check });
  }, { signal });
  offerClose.addEventListener("click", () => { offer.hidden = true; offered = null; }, { signal });

  const onPassed = (check: LabCheck) => {
    offered = check;
    offer.hidden = false;
  };

  const challenge = pillButton("Proponi sfida pratica", () => {
    void deps.sendPrompt(PROPOSE_LAB_CHECK_PROMPT);
  }, signal);
  const actions = document.createElement("div");
  actions.className = "slp-learn-actions";
  actions.append(challenge);

  dock.append(
    offer,
    actions,
    mountProfileSection(ctx, signal, workspaceId),
    flashcards.element,
    ...(deps.labHost ? [mountLabPicker(ctx, signal, workspaceId, deps.labHost, onPassed)] : []),
  );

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
      onOutcome: (outcome) => { if (outcome.kind === "passed") onPassed(check); },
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
  return { dock, checks, syncPending, loadChecks };
}
