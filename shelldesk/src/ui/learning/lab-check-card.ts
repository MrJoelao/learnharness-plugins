import { describeOutcome, type OutcomeView } from "../../core/learning-view.ts";
import type { LabCheckOutcome } from "../../core/lab-checks.ts";
import { liveStatus, pillButton, textElement } from "./dom.ts";

export interface LabCheckCardOptions {
  title: string;
  objective: string;
  command: string;
  /** Revealed one at a time. */
  hints: readonly string[];
  signal: AbortSignal;
  /** Runs the verification; resolves to the outcome or an error message. */
  run(): Promise<{ ok: true; outcome: LabCheckOutcome } | { ok: false; error: string }>;
  onOutcome?(outcome: LabCheckOutcome): void;
}

export interface PendingApproval {
  approve(): Promise<void>;
  deny(): Promise<void>;
}

export interface LabCheckCard {
  element: HTMLElement;
  setPending(pending: PendingApproval | null): void;
  showOutcome(outcome: LabCheckOutcome): void;
  dispose(): void;
}

export function createLabCheckCard(options: LabCheckCardOptions): LabCheckCard {
  const { signal } = options;
  const element = document.createElement("article");
  element.className = "slp-learn-card";
  element.setAttribute("aria-label", `Sfida pratica: ${options.title}`);

  const command = document.createElement("code");
  command.className = "slp-learn-command";
  command.textContent = options.command;
  command.setAttribute("aria-label", "Comando di verifica");

  const hintText = textElement("p", "slp-learn-hint", "");
  hintText.hidden = true;
  let revealed = 0;
  const hintButton = pillButton("", () => {
    revealed = Math.min(revealed + 1, options.hints.length);
    syncHints();
  }, signal, "slp-learn-pill--quiet");
  function syncHints(): void {
    hintText.hidden = revealed === 0;
    hintText.textContent = options.hints.slice(0, revealed).map((hint, i) => (options.hints.length > 1 ? `${i + 1}. ${hint}` : hint)).join("\n");
    hintButton.hidden = options.hints.length === 0 || revealed >= options.hints.length;
    hintButton.textContent = revealed === 0 ? "Mostra suggerimento" : `Altro suggerimento (${revealed + 1}/${options.hints.length})`;
  }
  syncHints();

  const outcomeEl = liveStatus("slp-learn-outcome");
  const actions = document.createElement("div");
  actions.className = "slp-learn-actions";

  let busy = false;
  const setBusy = (value: boolean) => {
    busy = value;
    for (const button of actions.querySelectorAll("button")) button.disabled = value;
  };
  const show = (view: OutcomeView) => {
    outcomeEl.dataset.tone = view.tone;
    outcomeEl.textContent = view.text;
  };
  const showOutcome = (outcome: LabCheckOutcome) => {
    show(describeOutcome(outcome));
    options.onOutcome?.(outcome);
  };

  const verify = pillButton("Verifica", () => {
    if (busy) return;
    setBusy(true);
    show({ tone: "warning", text: "Verifica in corso…" });
    options.run().then((result) => {
      if (result.ok) showOutcome(result.outcome);
      else show({ tone: "error", text: result.error });
    }, (error: unknown) => {
      show({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    }).finally(() => setBusy(false));
  }, signal, "slp-learn-pill--primary");

  let pending: PendingApproval | null = null;
  const decide = (approved: boolean) => {
    const current = pending;
    if (!current || busy) return;
    setBusy(true);
    show({ tone: "warning", text: approved ? "Verifica in corso…" : "Verifica rifiutata." });
    (approved ? current.approve() : current.deny()).catch((error: unknown) => {
      show({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    }).finally(() => setBusy(false));
  };
  const approve = pillButton("Approva verifica", () => decide(true), signal, "slp-learn-pill--primary");
  const deny = pillButton("Rifiuta", () => decide(false), signal);

  function setPending(next: PendingApproval | null): void {
    pending = next;
    verify.hidden = next !== null;
    approve.hidden = next === null;
    deny.hidden = next === null;
    if (next) show({ tone: "warning", text: "L’assistente chiede di verificare. Approvi?" });
  }
  actions.append(verify, approve, deny, hintButton);
  setPending(null);

  element.append(
    textElement("h4", "slp-learn-card-title", options.title),
    textElement("p", "slp-learn-card-objective", options.objective),
    command,
    hintText,
    actions,
    outcomeEl,
  );
  return { element, setPending, showOutcome, dispose: () => element.remove() };
}

