import type { PluginFrontendContext } from "learnharness-plugin-api";

export function confirmAction(
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  title: string,
  message: string,
  confirmLabel: string,
  destructive = false,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let dialog: ReturnType<PluginFrontendContext["ui"]["openDialog"]> | undefined;
    const buttonHandles: Array<{ dispose(): void }> = [];

    const finish = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      dialog?.dispose();
      resolve(confirmed);
    };

    try {
      dialog = ctx.ui.openDialog({
        title,
        content: (container, dialogSignal) => {
          const description = document.createElement("p");
          description.textContent = message;
          const actions = document.createElement("div");
          actions.className = "lh-no-drag";
          container.append(description, actions);
          buttonHandles.push(
            ctx.ui.mountButton(actions, {
              label: "Annulla",
              variant: "secondary",
              onClick: () => finish(false),
            }, { signal: dialogSignal }),
            ctx.ui.mountButton(actions, {
              label: confirmLabel,
              variant: destructive ? "destructive" : "default",
              onClick: () => finish(true),
            }, { signal: dialogSignal }),
          );
          return () => {
            for (const handle of buttonHandles.splice(0)) handle.dispose();
            if (!settled) {
              settled = true;
              resolve(false);
            }
          };
        },
        onClose: () => finish(false),
      }, { signal });
    } catch {
      finish(false);
    }
  });
}
