// A visible mount wrapper whose real content is hidden: proves test:ui does not count it as rendered.
export function activate(ctx) {
  ctx.registerView({
    id: "hidden",
    name: "Hidden View",
    mount(container) {
      const content = document.createElement("div");
      content.style.display = "none";
      content.textContent = "you cannot see me";
      container.append(content);
    },
  });
}
