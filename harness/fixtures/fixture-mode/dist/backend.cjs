// Fixture backend: a counter mode with RPC operations persisted in the plugin's data directory.
const fs = require("node:fs");
const path = require("node:path");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

exports.activate = (ctx) => {
  const fileFor = (input) => {
    const id = input && typeof input === "object" ? input.workspaceId : undefined;
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw new Error("workspaceId must be a plain id");
    return path.join(ctx.dataDirectory, `counter-${id}.json`);
  };
  const read = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")).count;
    } catch (error) {
      if (error.code === "ENOENT") return 0;
      throw error;
    }
  };
  const write = (file, count) => {
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ count }));
  };

  ctx.registerMode({
    id: "counter",
    name: "Counter Fixture",
    description: "A persistent counter driven by backend RPC.",
    category: "Practice",
    icon: "Brain",
    initializeWorkspace({ workspace, storage }) {
      storage.set("seed", { workspaceId: workspace.id, origin: "initializeWorkspace" });
    },
  });

  ctx.handle("counter.read", (input) => ({ count: read(fileFor(input)) }));

  ctx.handle("counter.increment", (input) => {
    const file = fileFor(input);
    const by = Number.isInteger(input.by) ? input.by : 1;
    const count = read(file) + by;
    write(file, count);
    ctx.events.emit("counter.changed", { workspaceId: input.workspaceId, count });
    return { count };
  });

  ctx.handle("counter.slow", async (input) => {
    await delay(Number.isInteger(input.ms) ? input.ms : 1200);
    return { count: read(fileFor(input)) };
  });

  ctx.handle("counter.fail", () => {
    throw new Error("Fixture failure: counter.fail always rejects");
  });
};
