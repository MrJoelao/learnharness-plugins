import type { ClassifiedFailure } from "../../core/assistant-failure.ts";

export interface HintAvailabilityState {
  busy: boolean;
  waitingForInput: boolean;
  blockingFailure: ClassifiedFailure | null;
  hasModel: boolean;
  hasSession: boolean;
}

/** Why the stuck-hint button cannot ask the assistant right now, or null when it can. */
export function hintUnavailableReason(state: HintAvailabilityState): string | null {
  const reasons: Array<string | false> = [
    (state.busy || state.waitingForInput) && "Disponibile quando l’assistente ha finito",
    state.blockingFailure !== null && state.blockingFailure.title,
    !state.hasModel && "Seleziona un modello per chiedere un indizio",
    !state.hasSession && "Assistente non ancora pronto",
  ];
  return reasons.find((reason) => reason !== false) ?? null;
}
