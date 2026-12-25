// Settings declared as a row schema: the host renders the rows itself (no mount callback, no aria-labelled mount point).
export function activate(ctx) {
  ctx.registerSettings({
    rows: [
      { key: "enabled", type: "toggle", label: "Fixture toggle", value: true, onChange() {} },
      { key: "name", type: "text", label: "Fixture name", value: "demo", onChange() {} },
    ],
  });
}
