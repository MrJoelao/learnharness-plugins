import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { ProjectedAgentSnapshot } from "../../core/agent-messages.ts";

type ButtonHandle = ReturnType<PluginFrontendContext["ui"]["mountButton"]>;
type PendingCommand = ProjectedAgentSnapshot["pendingCommands"][number];

export interface PendingCommandsOptions {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  container: HTMLElement;
  hasSession: () => boolean;
  isDisposed: () => boolean;
  announce: (text: string) => void;
  answerTool: (toolCallId: string, approved: boolean) => Promise<boolean>;
}

function textElement<K extends "div" | "code" | "p">(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

/** The approve/reject cards for commands the agent is waiting on. */
export function mountPendingCommands(options: PendingCommandsOptions) {
  const { ctx, signal, container } = options;
  let lastKey = "";
  const handles: ButtonHandle[] = [];

  function renderCard(item: PendingCommand): void {
    const card = document.createElement("div");
    card.className = "slp-assistant-pending-card";
    card.append(
      textElement("div", "slp-assistant-pending-title", "Conferma esecuzione comando"),
      textElement("code", "slp-assistant-pending-code", item.command || "(comando vuoto)"),
    );
    if (item.reason) card.appendChild(textElement("p", "slp-assistant-pending-reason", item.reason));
    const actions = document.createElement("div");
    actions.className = "slp-assistant-pending-actions lh-no-drag";
    card.appendChild(actions);
    container.appendChild(card);

    let settled = false;
    let approveHandle: ButtonHandle;
    let rejectHandle: ButtonHandle;
    const setDisabled = (disabled: boolean) => {
      approveHandle.update({ disabled });
      rejectHandle.update({ disabled });
    };
    const submitDecision = async (approved: boolean) => {
      if (settled || !options.hasSession()) return;
      settled = true;
      setDisabled(true);
      options.announce(approved ? "Esecuzione comando in corso…" : "Comando rifiutato.");
      const ok = await options.answerTool(item.toolCallId, approved);
      if (!ok && !options.isDisposed()) {
        settled = false;
        setDisabled(false);
      }
    };
    approveHandle = ctx.ui.mountButton(actions, {
      label: "Esegui",
      variant: "default",
      size: "xs",
      onClick: () => void submitDecision(true),
    }, { signal });
    rejectHandle = ctx.ui.mountButton(actions, {
      label: "Rifiuta",
      variant: "outline",
      size: "xs",
      onClick: () => void submitDecision(false),
    }, { signal });
    handles.push(approveHandle, rejectHandle);
  }

  function disposeHandles(): void {
    for (const handle of handles.splice(0)) handle.dispose();
  }

  return {
    render(pending: ProjectedAgentSnapshot["pendingCommands"]): void {
      const key = JSON.stringify(pending);
      if (key === lastKey) return;
      lastKey = key;
      disposeHandles();
      container.innerHTML = "";
      pending.forEach(renderCard);
    },
    /** Forces the next render to rebuild the cards. */
    reset(): void {
      lastKey = "";
    },
    dispose: disposeHandles,
  };
}
