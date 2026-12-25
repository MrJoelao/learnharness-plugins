// Intentionally empty UI: proves test:ui fails when the plugin renders nothing.
export function activate(ctx) {
  ctx.registerView({ id: "boom", name: "Throwing View", mount() { throw new Error("fixture mount failure"); } });
}
