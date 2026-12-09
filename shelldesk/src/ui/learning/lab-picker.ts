import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { LabCheck, LabCheckOutcome } from "../../core/lab-checks.ts";
import type { Reply } from "../../core/learning-view.ts";
import type { ActiveConnection } from "../../types/connection.ts";
import { createLabCheckCard } from "./lab-check-card.ts";
import { errorText, liveStatus, pillButton, section, textElement } from "./dom.ts";

export interface LabInfo {
  scenarioId: string;
  containerName: string;
}

/** Implemented by the workspace: swaps the terminal and assistant target to the sandbox and back. */
export interface LabHost {
  attach(lab: LabInfo, connection: ActiveConnection): Promise<void>;
  detach(): Promise<void>;
}

interface Scenario {
  id: string;
  title: string;
  objective: string;
  hints: string[];
  check: LabCheck;
}

type DockerStatus = { kind: "available" } | { kind: "unavailable"; reason: string };

const openSections = new Set<string>();

export function mountLabPicker(
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  workspaceId: string,
  host: LabHost,
  onPassed: (check: LabCheck) => void,
): HTMLElement {
  const { details, body } = section("Laboratorio guasto", "slp-learn-labs");
  details.open = openSections.has(workspaceId);
  details.addEventListener("toggle", () => {
    if (details.open) openSections.add(workspaceId);
    else openSections.delete(workspaceId);
  }, { signal });

  const select = document.createElement("select");
  select.className = "slp-learn-select";
  select.setAttribute("aria-label", "Scenario del laboratorio");
  const status = liveStatus("slp-learn-status");
  const actions = document.createElement("div");
  actions.className = "slp-learn-actions";
  const cardHost = document.createElement("div");
  let scenarios: Scenario[] = [];
  let docker: DockerStatus = { kind: "unavailable", reason: "verifica in corso" };
  let running: LabInfo | null = null;
  let busy = false;

  const start = pillButton("Avvia", () => void run("lab-start", { scenarioId: select.value }, "Avvio del laboratorio…"), signal, "slp-learn-pill--primary");
  const reset = pillButton("Reset", () => void run("lab-reset", {}, "Ripristino del laboratorio…"), signal);
  const destroy = pillButton("Distruggi", () => void destroyLab(), signal);
  actions.append(start, reset, destroy);

  function sync(): void {
    const unavailable = docker.kind === "unavailable";
    select.disabled = unavailable || busy || running !== null;
    start.hidden = running !== null;
    reset.hidden = destroy.hidden = running === null;
    for (const button of [start, reset, destroy]) button.disabled = unavailable || busy || scenarios.length === 0;
    if (docker.kind === "unavailable") status.textContent = `Docker non disponibile (${docker.reason}). Avvia Docker per usare i laboratori.`;
    cardHost.replaceChildren();
    const scenario = scenarios.find((s) => s.id === running?.scenarioId);
    if (!running || !scenario) return;
    select.value = scenario.id;
    const card = createLabCheckCard({
      title: scenario.title,
      objective: scenario.objective,
      command: scenario.check.verificationCommand,
      hints: scenario.hints,
      signal,
      run: () => ctx.call<Reply<{ outcome: LabCheckOutcome }>>("lab-check-run", { workspaceId, scenarioId: scenario.id }),
      onOutcome: (outcome) => { if (outcome.kind === "passed") onPassed(scenario.check); },
    });
    cardHost.append(card.element);
  }

  async function run(handler: "lab-start" | "lab-reset", extra: Record<string, unknown>, message: string): Promise<void> {
    if (busy) return;
    busy = true;
    sync();
    status.textContent = message;
    try {
      const result = await ctx.call<Reply<{ lab: LabInfo; connection: ActiveConnection }>>(handler, { workspaceId, ...extra });
      if (!result.ok) {
        status.textContent = result.error;
        return;
      }
      running = result.lab;
      status.textContent = "Laboratorio attivo: terminale e assistente lavorano nel container.";
      await host.attach(result.lab, result.connection);
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      busy = false;
      if (!signal.aborted) sync();
    }
  }

  async function destroyLab(): Promise<void> {
    if (busy) return;
    busy = true;
    sync();
    status.textContent = "Chiusura del laboratorio…";
    try {
      await host.detach();
      running = null;
      status.textContent = "Laboratorio rimosso.";
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      busy = false;
      if (!signal.aborted) sync();
    }
  }

  void Promise.all([
    ctx.call<Reply<{ scenarios: Scenario[] }>>("lab-scenarios-list"),
    ctx.call<Reply<{ docker: DockerStatus; lab: LabInfo | null }>>("lab-docker-status", { workspaceId }),
  ]).then(([list, state]) => {
    if (signal.aborted) return;
    if (list.ok) {
      scenarios = list.scenarios;
      select.replaceChildren(...scenarios.map((s) => {
        const option = document.createElement("option");
        option.value = s.id;
        option.textContent = s.title;
        return option;
      }));
    }
    if (state.ok) {
      docker = state.docker;
      running = state.lab;
    } else {
      docker = { kind: "unavailable", reason: state.error };
    }
    if (docker.kind === "available") status.textContent = "";
    sync();
  }, (error: unknown) => {
    if (signal.aborted) return;
    docker = { kind: "unavailable", reason: errorText(error) };
    sync();
  });

  body.append(
    textElement("p", "slp-learn-empty", "Un container Docker isolato con un problema da risolvere. Terminale e assistente lavorano lì dentro."),
    select, actions, status, cardHost,
  );
  sync();
  return details;
}
