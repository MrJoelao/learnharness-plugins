// Intentionally empty UI: the host inserts a private slot before calling mount(); the slot alone is not plugin content.
export function activate(ctx) {
  ctx.registerModeRenderer(ctx.manifest.id, "empty", { mount() {} });
}
