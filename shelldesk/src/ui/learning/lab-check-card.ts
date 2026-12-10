import { describeOutcome, type OutcomeView } from "../../core/learning-view.ts";
import type { LabCheckOutcome } from "../../core/lab-checks.ts";
import { liveStatus, pillButton, textElement } from "./dom.ts";

export interface LabCheckCardContent {
  title: string;
  objective: string;
  command: string;
  hint: string;
  /** Runs the verification; resolves to the outcome or an error message. */
  run(): Promise<{ ok: true; outcome: LabCheckOutcome } | { ok: false; error: string }>;
  /** Called with the outcome of a run the student started from this card. */
  onOutcome(outcome: LabCheckOutcome): void;
}

export interface LabCheckCardOptions extends LabCheckCardContent {
  signal: AbortSignal;
}

export interface LabCheckCard {
  element: HTMLElement;
  /** Shows new content in the same node; hides the hint again and clears the outcome. */
  update(content: LabCheckCardContent): void;
  showOutcome(outcome: LabCheckOutcome): void;
  dispose(): void;
}

export function createLabCheckCard(options: LabCheckCardOptions): LabCheckCard {
  const { signal, ...initial } = options;
  let content: LabCheckCardContent = initial;

  const element = document.createElement("article");
  element.className = "slp-learn-card";
  const titleEl = textElement("h4", "slp-learn-card-title", "");
  const objectiveEl = textElement("p", "slp-learn-card-objective", "");
  const commandEl = document.createElement("code");
  commandEl.className = "slp-learn-command";
  commandEl.setAttribute("aria-label", "Comando di verifica");
  const hintEl = textElement("p", "slp-learn-hint", "");
  let hintShown = false;
  const hintButton = pillButton("", () => {
    hintShown = !hintShown;
    render();
  }, signal, "slp-learn-pill--quiet");

  const outcomeEl = liveStatus("slp-learn-outcome");
  const actions = document.createElement("div");
  actions.className = "slp-learn-actions";

  function render(): void {
    element.setAttribute("aria-label", `Sfida pratica: ${content.title}`);
    titleEl.textContent = content.title;
    objectiveEl.textContent = content.objective;
    commandEl.textContent = content.command;
    hintEl.textContent = content.hint;
    hintEl.hidden = !hintShown;
    hintButton.textContent = hintShown ? "Nascondi suggerimento" : "Mostra suggerimento";
  }

  let busy = false;
  const setBusy = (value: boolean) => {
    busy = value;
    for (const button of actions.querySelectorAll("button")) button.disabled = value;
  };
  const show = (view: OutcomeView) => {
    outcomeEl.dataset.tone = view.tone;
    outcomeEl.textContent = view.text;
  };
  const showOutcome = (outcome: LabCheckOutcome) => show(describeOutcome(outcome));

  const verify = pillButton("Verifica", () => {
    if (busy) return;
    const started = content;
    setBusy(true);
    show({ tone: "pending", text: "Verifica in corso…" });
    const settle = (view: OutcomeView) => {
      if (started === content) show(view);
    };
    started.run().then((result) => {
      if (result.ok) {
        settle(describeOutcome(result.outcome));
        started.onOutcome(result.outcome);
      } else settle({ tone: "error", text: result.error });
    }, (error: unknown) => {
      settle({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    }).finally(() => setBusy(false));
  }, signal, "slp-learn-pill--primary");

  actions.append(verify, hintButton);
  element.append(titleEl, objectiveEl, commandEl, hintEl, actions, outcomeEl);
  render();

  return {
    element,
    update(next) {
      content = next;
      hintShown = false;
      outcomeEl.removeAttribute("data-tone");
      outcomeEl.textContent = "";
      render();
    },
    showOutcome,
    dispose: () => element.remove(),
  };
}
