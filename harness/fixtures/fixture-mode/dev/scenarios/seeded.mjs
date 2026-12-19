export async function setup(ctx) {
  const main = ctx.surfaces.find((s) => s.id === "main");
  const { count } = await ctx.api.callPlugin("counter.increment", { workspaceId: main.workspaceId, by: 5 });
  ctx.log(`seeded counter to ${count}`);
}
