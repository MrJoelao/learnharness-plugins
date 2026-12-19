#!/usr/bin/env node
/**
 * Stop the preview instance of this checkout: `npm run plugin:stop`. Idempotent.
 * A foreground preview or test:ui whose owner still runs in another terminal is only stopped with `--force`.
 * Runs the scenario `teardown` (a failing teardown is reported, the instance is stopped anyway and the exit code is 1),
 * closes the Agent Browser session bound to the instance, then stops it and deletes its scratch.
 * A dead instance is only cleaned up. An instance this harness did not start is never touched.
 */
import path from "node:path";
import { requireHost } from "./lib/launcher.mjs";
import { legacyMessage, stopBlocker } from "./lib/lifecycle-pure.mjs";
import { inspectInstance, reapStale, stopOwned } from "./lib/lifecycle.mjs";
import { main } from "./lib/plugin.mjs";

await main(async () => {
  const log = (m) => console.error(`[plugin:stop] ${m}`);
  const host = requireHost();
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const target = args.find((a) => a !== "--force");
  const c = await inspectInstance(host);
  if (c.state === "none") return log("no running instance");
  if (target && path.resolve(target) !== c.scratch && target !== c.scratch) {
    log(`${target} is not the instance of this checkout (${c.scratch}); nothing stopped`);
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
  if (c.state === "legacy") {
    log(legacyMessage(c));
    process.exit(1);
  }
  const blocked = stopBlocker(c, { force });
  if (blocked) {
    log(blocked);
    process.exit(1);
  }
  const { code, teardownError } = await stopOwned(host, c, log);
  process.exit(code || (teardownError ? 1 : 0));
});
