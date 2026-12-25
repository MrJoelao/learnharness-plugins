// Intentionally broken UI: proves test:ui fails on plugin-owned layout and accessibility problems.
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

export function activate(ctx) {
  ctx.registerView({
    id: "broken",
    name: "Broken UI",
    mount(container, signal) {
      const root = document.createElement("div");
      root.className = "lh-root";
      root.dataset.testid = "bad-root";
      root.innerHTML = `<section class="bad-card"><h2>Broken UI</h2><div class="bad-wide" data-testid="bad-wide">This block is wider than any window the harness tests.</div><img src="${PIXEL}" width="16" height="16"><button type="button" class="bad-icon"></button></section>`;
      container.append(root);
      signal.addEventListener("abort", () => root.remove(), { once: true });
    },
  });
}
