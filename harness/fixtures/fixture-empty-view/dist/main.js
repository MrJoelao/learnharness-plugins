// Intentionally empty UI: proves test:ui fails when the plugin renders nothing.
export function activate(ctx) {
  ctx.registerView({ id: "empty", name: "Empty View", mount() {} });
}
