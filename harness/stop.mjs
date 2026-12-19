#!/usr/bin/env node
/**
 * Stop the preview instance of this checkout: `npm run plugin:stop`. Idempotent.
 * Runs the scenario `teardown` (a failing teardown is reported, the instance is stopped anyway and the exit code is 1),
 * closes the Agent Browser session bound to the instance, then stops it and deletes its scratch.
 * A dead instance is only cleaned up. An instance this harness did not start is never touched.
 */
import path from "node:path";
import { requireHost } from "./lib/launcher.mjs";
import { inspectInstance, reapStale, stopOwned } from "./lib/lifecycle.mjs";
import { main } from "./lib/plugin.mjs";

await main(async () => {
  const log = (m) => console.error(`[plugin:stop] ${m}`);
  const host = requireHost();
  const c = await inspectInstance(host);
  if (c.state === "none") return log("no running instance");
  if (process.argv[2] && path.resolve(process.argv[2]) !== c.scratch && process.argv[2] !== c.scratch) {
    log(`${process.argv[2]} is not the instance of this checkout (${c.scratch}); nothing stopped`);
    process.exit(1);
  }
  if (c.state === "stale") {
    log(`dead instance (${c.reason}); cleaning up ${c.scratch}`);
    return reapStale(host, c);
  }
  if (c.state === "foreign") {
    log(`the instance in this checkout (${c.scratch}) was not started by this harness; not touching it`);
    process.exit(1);
  }
  const { code, teardownError } = await stopOwned(host, c, log);
  process.exit(code || (teardownError ? 1 : 0));
});
