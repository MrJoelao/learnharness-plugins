// Fixture backend: registers a mode whose frontend renderer renders nothing.
exports.activate = (ctx) => {
  ctx.registerMode({ id: "empty", name: "Empty Mode Fixture", description: "Its renderer mounts nothing.", category: "Practice", icon: "Brain", initializeWorkspace() {} });
};
