// Intentionally empty UI: proves test:ui fails when the plugin renders nothing.
export function activate(ctx) {
  ctx.registerSettings(() => {});
}
