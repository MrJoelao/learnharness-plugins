// Fixture renderer: drives the backend counter through ctx.call and listens to its notifications.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function activate(ctx) {
  ctx.registerModeRenderer(ctx.manifest.id, "counter", {
    async mount(container, { workspace, storage, signal }) {
      const input = { workspaceId: workspace.id };
      const root = el("div", "lh-root");
      root.dataset.testid = "fm-root";
      const card = el("section", "fm-card fv-card");
      const value = el("p", "fm-value", "-");
      value.dataset.testid = "counter-value";
      const async = el("p", "fv-status", "async: idle");
      async.dataset.testid = "async-status";
      const event = el("p", "fv-status", "event: none");
      event.dataset.testid = "last-event";
      const seed = el("p", "fv-status", "seed: none");
      seed.dataset.testid = "seed-info";
      const error = el("p", "fm-error");
      error.dataset.testid = "error-box";
      error.setAttribute("role", "alert");
      error.hidden = true;
      const row = el("div", "fm-row");
      card.append(el("h2", "", workspace.title), value, row, async, event, seed, error);
      root.append(card);
      container.append(root);

      const show = (count) => { value.textContent = String(count); };
      const run = async (label, work) => {
        error.hidden = true;
        async.textContent = `${label}: loading`;
        root.setAttribute("aria-busy", "true");
        try {
          await work();
          if (!signal.aborted) async.textContent = `${label}: done`;
        } catch (cause) {
          if (signal.aborted) return;
          async.textContent = `${label}: failed`;
          error.textContent = cause instanceof Error ? cause.message : String(cause);
          error.hidden = false;
        } finally {
          root.removeAttribute("aria-busy");
        }
      };

      const buttons = [
        ["increment", "Increment", () => run("increment", async () => show((await ctx.call("counter.increment", input)).count))],
        ["slow", "Run slow task", () => run("slow", async () => show((await ctx.call("counter.slow", input)).count))],
        ["fail", "Run failing task", () => run("fail", () => ctx.call("counter.fail", input))],
      ].map(([key, label, onClick]) => {
        const slot = el("div");
        slot.dataset.testid = `btn-${key}`;
        row.append(slot);
        return ctx.ui.mountButton(slot, { label, onClick }, { signal });
      });

      const unsubscribe = ctx.onNotification((note) => {
        if (note.topic !== "counter.changed" || note.data?.workspaceId !== workspace.id) return;
        event.textContent = `event: count ${note.data.count}`;
      });
      signal.addEventListener("abort", () => {
        unsubscribe();
        for (const button of buttons) button.dispose();
        root.remove();
      }, { once: true });

      const [initial, stored] = await Promise.all([ctx.call("counter.read", input), storage.get("seed")]);
      if (signal.aborted) return;
      show(initial.count);
      seed.textContent = `seed: ${stored?.origin ?? "none"}`;
    },
  });
}
