import type { PluginFrontendContext } from "learnharness-plugin-api";
import { blockingActionLabel, type ClassifiedFailure } from "../../core/assistant-failure.ts";
import { copyText } from "./clipboard.ts";

type ButtonHandle = ReturnType<PluginFrontendContext["ui"]["mountButton"]>;
type ActionSpec = { label: string; variant: "default" | "outline" | "ghost"; onClick: () => void };

export interface FailureBlockOptions {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  /** Bare container for the one-line «could not send» notice above the composer. */
  sendErrorHost: HTMLElement;
  /** Bare container for the banner shown while the model catalog or the session is unavailable. */
  bannerHost: HTMLElement;
  /** Retries the last request after a failed turn. */
  onRetryTurn(): void;
  onChangeModel(): void;
  /** Retries what the blocking banner is waiting on. */
  onRetryBlocking(failure: ClassifiedFailure): void;
}

export interface TurnOptions {
  /** False when «Riprova» cannot work for this history. */
  canRetry?: boolean;
  /** Muted line saying what «Riprova» will do. */
  retryNote?: string;
}

export interface FailureBlock {
  /** The inline block of the last turn; the caller decides where it sits in the conversation. */
  turnElement: HTMLElement;
  showTurn(failure: ClassifiedFailure, escalated: boolean, turn?: TurnOptions): void;
  clearTurn(): void;
  showBanner(failure: ClassifiedFailure | null): void;
  /** Disables the banner action while its retry is running. */
  setBannerPending(pending: boolean): void;
  showSendError(failure: ClassifiedFailure, title?: string): void;
  hideSendError(): void;
  dispose(): void;
}

/** Renders the three places a failure can appear: the inline turn block, the blocking banner and the send-rejected line. */
export function mountFailureBlock(host: HTMLElement, options: FailureBlockOptions): FailureBlock {
  const { ctx, signal, sendErrorHost, bannerHost } = options;
  const turnHandles: ButtonHandle[] = [];
  const bannerHandles: ButtonHandle[] = [];
  const feedbackTimers = new Set<ReturnType<typeof setTimeout>>();
  let turnKey = "";
  let renderToken = 0;
  let bannerKey = "";
  let bannerPending = false;
  let disposed = false;

  host.className = "slp-assistant-failure-host";

  sendErrorHost.className = "slp-assistant-send-error";
  sendErrorHost.setAttribute("role", "alert");
  sendErrorHost.hidden = true;
  const sendErrorText = document.createElement("span");
  sendErrorText.className = "slp-assistant-send-error-text";
  const sendErrorActions = document.createElement("div");
  sendErrorActions.className = "slp-assistant-send-error-actions lh-no-drag";
  sendErrorHost.append(sendErrorText, sendErrorActions);

  bannerHost.className = "slp-assistant-blocking";
  bannerHost.setAttribute("role", "alert");
  bannerHost.hidden = true;

  function hideSendError(): void {
    sendErrorHost.hidden = true;
    sendErrorText.textContent = "";
  }

  const sendErrorDismiss = ctx.ui.mountButton(sendErrorActions, {
    label: "Chiudi",
    variant: "ghost",
    size: "xs",
    onClick: hideSendError,
  }, { signal });

  function mountActionButtons(into: HTMLElement, handles: ButtonHandle[], specs: readonly ActionSpec[]): void {
    for (const spec of specs) {
      handles.push(ctx.ui.mountButton(into, { label: spec.label, variant: spec.variant, size: "xs", onClick: spec.onClick }, { signal }));
    }
  }

  function titleAndHint(failure: ClassifiedFailure): [HTMLElement, HTMLElement] {
    const title = document.createElement("div");
    title.className = "slp-assistant-failure-title";
    title.textContent = failure.title;
    const hint = document.createElement("p");
    hint.className = "slp-assistant-failure-hint";
    hint.textContent = failure.hint;
    return [title, hint];
  }

  function showBanner(failure: ClassifiedFailure | null): void {
    const key = failure ? `${failure.kind}|${failure.detail}` : "";
    if (key === bannerKey) return;
    bannerKey = key;
    for (const handle of bannerHandles.splice(0)) handle.dispose();
    bannerHost.replaceChildren();
    bannerHost.hidden = failure === null;
    if (!failure) return;
    bannerHost.append(...titleAndHint(failure));
    const actionLabel = blockingActionLabel(failure);
    if (actionLabel) {
      const actions = document.createElement("div");
      actions.className = "slp-assistant-failure-actions lh-no-drag";
      bannerHost.append(actions);
      mountActionButtons(actions, bannerHandles, [{ label: actionLabel, variant: "default", onClick: () => options.onRetryBlocking(failure) }]);
      for (const handle of bannerHandles) handle.update({ disabled: bannerPending });
    }
  }

  function setBannerPending(pending: boolean): void {
    bannerPending = pending;
    for (const handle of bannerHandles) handle.update({ disabled: pending });
  }

  function showSendError(failure: ClassifiedFailure, title = failure.title): void {
    sendErrorText.textContent = `${title}. ${failure.hint}`.replace(/\.\.$/, ".");
    sendErrorHost.hidden = false;
  }

  function resetTurnState(): void {
    renderToken += 1;
    for (const timer of feedbackTimers) clearTimeout(timer);
    feedbackTimers.clear();
    for (const handle of turnHandles.splice(0)) handle.dispose();
  }

  function renderTurn(failure: ClassifiedFailure, escalated: boolean, turn: TurnOptions): void {
    resetTurnState();
    const token = renderToken;
    const canRetry = turn.canRetry !== false;
    host.replaceChildren();
    host.dataset.kind = failure.kind;
    if (failure.kind === "user-stopped") {
      const label = document.createElement("p");
      label.className = "slp-assistant-stopped";
      label.textContent = failure.title;
      host.append(label);
      return;
    }
    const block = document.createElement("div");
    block.className = "slp-assistant-failure";
    block.dataset.tone = failure.tone;
    block.setAttribute("role", "alert");
    block.append(...titleAndHint(failure));
    if (failure.detail) {
      const details = document.createElement("details");
      details.className = "slp-assistant-failure-details";
      const summary = document.createElement("summary");
      summary.textContent = "Dettagli";
      const pre = document.createElement("pre");
      pre.textContent = failure.detail;
      details.append(summary, pre);
      block.append(details);
    }
    const actions = document.createElement("div");
    actions.className = "slp-assistant-failure-actions lh-no-drag";
    const showsRetry = canRetry && (escalated || failure.retryable);
    if (showsRetry && turn.retryNote) {
      const note = document.createElement("p");
      note.className = "slp-assistant-failure-note";
      note.textContent = turn.retryNote;
      block.append(note);
    }
    block.append(actions);
    host.append(block);

    const retry = { label: "Riprova", onClick: options.onRetryTurn };
    const change = { label: escalated ? "Prova un altro modello" : "Cambia modello", onClick: options.onChangeModel };
    const specs: ActionSpec[] = [];
    if (escalated) {
      specs.push({ ...change, variant: "default" });
      if (canRetry) specs.push({ ...retry, variant: "outline" });
    } else if (failure.retryable && canRetry) {
      specs.push({ ...retry, variant: "default" }, { ...change, variant: "outline" });
    } else {
      specs.push({ ...change, variant: "default" });
    }
    mountActionButtons(actions, turnHandles, specs);
    if (failure.detail) {
      const copyHandle = ctx.ui.mountButton(actions, {
        label: "Copia dettagli",
        variant: "ghost",
        size: "xs",
        onClick: async () => {
          const label = await copyText(`${failure.title}\n${failure.detail}`) ? "Copiato" : "Copia non riuscita";
          if (disposed || token !== renderToken) return;
          copyHandle.update({ label });
          const timer = setTimeout(() => {
            feedbackTimers.delete(timer);
            if (!disposed && token === renderToken) copyHandle.update({ label: "Copia dettagli" });
          }, 1500);
          feedbackTimers.add(timer);
        },
      }, { signal });
      turnHandles.push(copyHandle);
    }
  }

  function showTurn(failure: ClassifiedFailure, escalated: boolean, turn: TurnOptions = {}): void {
    const key = `${failure.kind}|${failure.detail}|${escalated}|${turn.canRetry !== false}|${turn.retryNote ?? ""}`;
    if (key === turnKey) return;
    renderTurn(failure, escalated, turn);
    turnKey = key;
  }

  function clearTurn(): void {
    turnKey = "";
    resetTurnState();
    host.replaceChildren();
    host.remove();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const timer of feedbackTimers) clearTimeout(timer);
    feedbackTimers.clear();
    for (const handle of turnHandles.splice(0)) handle.dispose();
    for (const handle of bannerHandles.splice(0)) handle.dispose();
    sendErrorDismiss.dispose();
  }

  signal.addEventListener("abort", dispose, { once: true });
  return { turnElement: host, showTurn, clearTurn, showBanner, setBannerPending, showSendError, hideSendError, dispose };
}
