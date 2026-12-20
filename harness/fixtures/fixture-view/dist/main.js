// Frontend-only fixture: one view and one settings page, using only SDK-declared host UI.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function activate(ctx) {
  ctx.registerView({
    id: "panel",
    name: "Fixture Panel",
    mount(container, signal) {
      const root = el("div", "lh-root");
      root.dataset.testid = "fv-root";
      const card = el("section", "fv-card");
      const status = el("p", "fv-status", "dialog: closed");
      status.dataset.testid = "fv-status";
      const slot = el("div");
      slot.dataset.testid = "fv-slot";
      const form = el("form", "fv-form");
      form.noValidate = true;
      const label = el("label", "", "Name");
      label.htmlFor = "fv-name";
      const input = el("input");
      input.id = "fv-name";
      input.required = true;
      input.setAttribute("aria-describedby", "fv-name-error");
      const error = el("p", "fv-error");
      error.id = "fv-name-error";
      error.hidden = true;
      const result = el("p", "fv-status");
      result.dataset.testid = "fv-result";
      const submit = el("button", "fv-submit", "Save");
      submit.type = "submit";
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const empty = !input.value.trim();
        input.setAttribute("aria-invalid", String(empty));
        error.hidden = !empty;
        error.textContent = empty ? "Name is required" : "";
        result.textContent = empty ? "" : `saved: ${input.value.trim()}`;
      });
      form.append(label, input, error, submit, result);
      card.append(el("h2", "", "Fixture view"), slot, form, status);
      root.append(card);
      container.append(root);

      let dialog = null;
      const setClosed = () => {
        dialog = null;
        status.textContent = "dialog: closed";
      };
      const openDialog = () => {
        if (dialog) return;
        dialog = ctx.ui.openDialog(
          {
            title: "Fixture dialog",
            onClose: setClosed,
            content: (body) => {
              const wrap = el("div", "lh-root fv-dialog");
              const text = el("p", "", "Dialog body");
              text.dataset.testid = "fv-dialog-body";
              wrap.append(text);
              body.append(wrap);
            },
          },
          { signal },
        );
        status.textContent = "dialog: open";
      };
      const button = ctx.ui.mountButton(slot, { label: "Open dialog", onClick: openDialog }, { signal });

      signal.addEventListener("abort", () => {
        dialog?.dispose();
        button.dispose();
        root.remove();
      }, { once: true });
    },
  });

  ctx.registerSettings((container, signal) => {
    const root = el("div", "lh-root");
    const card = el("section", "fv-card");
    const note = el("p", "", "Fixture settings");
    note.dataset.testid = "fv-settings";
    const slot = el("div");
    card.append(note, slot);
    root.append(card);
    container.append(root);
    const button = ctx.ui.mountButton(slot, { label: "Settings action", variant: "outline", onClick: () => { note.textContent = "Fixture settings: clicked"; } }, { signal });
    signal.addEventListener("abort", () => {
      button.dispose();
      root.remove();
    }, { once: true });
  });
}
