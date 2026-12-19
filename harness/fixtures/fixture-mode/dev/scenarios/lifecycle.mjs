import fs from "node:fs";

const mark = (what) => process.env.LH_LIFECYCLE_MARKER && fs.appendFileSync(process.env.LH_LIFECYCLE_MARKER, `${what}\n`);

export async function setup() {
  mark("setup");
  if (process.env.LH_LIFECYCLE_FAIL === "setup") throw new Error("lifecycle setup failed on purpose");
  if (process.env.LH_LIFECYCLE_FAIL === "hang") await new Promise(() => {});
}

export async function teardown(ctx) {
  mark("teardown");
  if (process.env.LH_LIFECYCLE_PROBE) mark(await ctx.api.get("/api/themes").then(() => "teardown-server-up", () => "teardown-server-down"));
  if (process.env.LH_LIFECYCLE_FAIL === "teardown") throw new Error("lifecycle teardown failed on purpose");
}
