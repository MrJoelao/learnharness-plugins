import type { PluginFrontendContext } from "learnharness-plugin-api";
import { parseLabCheck, type LabCheck, type LabCheckOutcome } from "../../core/lab-checks.ts";
import { parseLabCheckOutcome, type Reply } from "../../core/learning-view.ts";
import { createLabCheckCard, type LabCheckCard, type LabCheckCardContent } from "./lab-check-card.ts";

export interface LabCheckCardsDeps {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  workspaceId: string;
  getSessionId(): string | undefined;
  getContainerId(): string | undefined;
  /** The message that proposed the check, or null while it is not rendered yet. */
  findAnchor(toolCallId: string): HTMLElement | null;
  /** Puts a card that has no anchor at the end of the conversation. */
  placeAtEnd(element: HTMLElement): void;
  /** The student ran a check from its card. */
  onOutcome(check: LabCheck, outcome: LabCheckOutcome): void;
}

export interface LabCheckCards {
  /** Follows the session and moves each card after the message that proposed it; call after every render. */
  sync(): void;
  /** Scrolls to the card proposed by a tool call; false when it is not rendered. */
  reveal(toolCallId: string): boolean;
}

interface Placed {
  /** Stable JSON of the check the card shows; a re-proposed check with the same id replaces the card's content when it differs. */
  key: string;
  check: LabCheck;
  toolCallId: string | null;
  card: LabCheckCard;
}

export function mountLabCheckCards(deps: LabCheckCardsDeps): LabCheckCards {
  const { ctx, signal, workspaceId } = deps;
  const placed = new Map<string, Placed>();
  let loadedSession: string | undefined;

  function layout(): void {
    const tails = new Map<HTMLElement, HTMLElement>();
    for (const { toolCallId, card } of placed.values()) {
      const anchor = toolCallId ? deps.findAnchor(toolCallId) : null;
      if (!anchor) {
        if (!card.element.isConnected) deps.placeAtEnd(card.element);
        continue;
      }
      const after = tails.get(anchor) ?? anchor;
      if (after.nextElementSibling !== card.element) after.after(card.element);
      tails.set(anchor, card.element);
    }
  }

  function contentFor(check: LabCheck): LabCheckCardContent {
    return {
      title: check.title,
      objective: check.objective,
      command: check.verificationCommand,
      hint: check.hint,
      run: () => ctx.call<Reply<{ outcome: LabCheckOutcome }>>("lab-check-run", {
        workspaceId,
        check,
        containerId: deps.getContainerId(),
      }),
      onOutcome: (outcome) => deps.onOutcome(check, outcome),
    };
  }

  function addCheck(check: LabCheck, toolCallId: string | null): { entry: Placed; changed: boolean } {
    const key = JSON.stringify(check);
    const existing = placed.get(check.id);
    if (existing) {
      if (toolCallId) existing.toolCallId = toolCallId;
      if (existing.key === key) return { entry: existing, changed: false };
      existing.key = key;
      existing.check = check;
      existing.card.update(contentFor(check));
      return { entry: existing, changed: true };
    }
    const entry: Placed = { key, check, toolCallId, card: createLabCheckCard({ ...contentFor(check), signal }) };
    placed.set(check.id, entry);
    return { entry, changed: true };
  }

  function clear(): void {
    for (const { card } of placed.values()) card.dispose();
    placed.clear();
  }

  async function load(sessionId: string): Promise<void> {
    try {
      const result = await ctx.call<Reply<{ checks: unknown[]; toolCallIds?: Record<string, string> }>>("lab-check-list", { sessionId });
      if (signal.aborted || !result.ok || deps.getSessionId() !== sessionId) return;
      for (const raw of result.checks) {
        const check = parseLabCheck(raw);
        if (check) addCheck(check, result.toolCallIds?.[check.id] ?? null);
      }
      layout();
    } catch {
      // Cards are an enhancement; the chat keeps working without them.
    }
  }

  function sync(): void {
    const sessionId = deps.getSessionId();
    if (sessionId !== loadedSession) {
      clear();
      loadedSession = sessionId;
      if (sessionId) void load(sessionId);
    }
    layout();
  }

  const unsubscribe = ctx.onNotification((event) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    if (event.topic === "lab-check-proposed" && "sessionId" in data && data.sessionId === deps.getSessionId() && "check" in data) {
      const check = parseLabCheck(data.check);
      if (!check) return;
      const toolCallId = "toolCallId" in data && typeof data.toolCallId === "string" ? data.toolCallId : null;
      const { entry, changed } = addCheck(check, toolCallId);
      layout();
      if (changed) entry.card.element.scrollIntoView({ block: "nearest" });
    } else if (event.topic === "lab-check-result" && "workspaceId" in data && data.workspaceId === workspaceId && "checkId" in data && typeof data.checkId === "string" && "verificationCommand" in data && typeof data.verificationCommand === "string" && "outcome" in data) {
      const outcome = parseLabCheckOutcome(data.outcome);
      const entry = placed.get(data.checkId);
      // A run of an older command with the same check id must not paint the card that replaced it.
      if (outcome && entry && entry.check.verificationCommand === data.verificationCommand) entry.card.showOutcome(outcome);
    }
  });
  signal.addEventListener("abort", () => {
    unsubscribe();
    clear();
  }, { once: true });

  function reveal(toolCallId: string): boolean {
    for (const entry of placed.values()) {
      if (entry.toolCallId !== toolCallId || !entry.card.element.isConnected) continue;
      entry.card.element.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return true;
    }
    return false;
  }

  return { sync, reveal };
}
