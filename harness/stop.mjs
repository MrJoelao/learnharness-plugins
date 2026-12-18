#!/usr/bin/env node
/**
 * Stop a preview instance: `npm run plugin:stop -- [<scratch>]` (default: the one in the host lock). Idempotent.
 * Closes the Agent Browser session bound to the scratch first. Scenario `teardown` hooks are NOT run here
 * (only foreground `plugin:preview` and `test:ui` run them).
 */
import { closeBrowserSession, readLock, requireHost, stopInstance } from "./lib/launcher.mjs";
import { main } from "./lib/plugin.mjs";

await main(async () => {
  const host = requireHost();
  const scratch = process.argv[2] ?? (await readLock(host))?.scratch;
  if (!scratch) return console.error("[plugin:stop] no running instance");
  closeBrowserSession(host, scratch);
  process.exit(stopInstance(host, scratch));
});
