// A visible mount wrapper whose only text is fully transparent: proves test:ui does not count it as rendered.
export function activate(ctx) {
  ctx.registerView({
    id: "transparent",
    name: "Transparent View",
    mount(container) {
      const content = document.createElement("div");
      content.style.opacity = "0";
      content.textContent = "you cannot see me";
      container.append(content);
    },
  });
}
