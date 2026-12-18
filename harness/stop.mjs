#!/usr/bin/env node
/** Stop a preview instance: `npm run plugin:stop -- [<scratch>]` (default: the one in the host lock). Idempotent. */
import { readLock, requireHost, stopInstance } from "./lib/launcher.mjs";
import { main } from "./lib/plugin.mjs";

await main(async () => {
  const host = requireHost();
  const scratch = process.argv[2] ?? readLock(host)?.scratch;
  if (!scratch) return console.error("[plugin:stop] no running instance");
  process.exit(stopInstance(host, scratch));
});
