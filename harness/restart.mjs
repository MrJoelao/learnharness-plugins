#!/usr/bin/env node
/**
 * Rebuild a plugin and restart the detached instance on the same scratch (storage survives):
 *   npm run plugin:restart -- [<plugin-id>] [--path <dir>] [--scratch <dir>] [--no-build] [--json]
 * Works on instances started with `plugin:preview --detach`; a foreground preview exits when its server restarts.
 */
import { parseArgs } from "node:util";
import { readLock, requireHost, restartInstance } from "./lib/launcher.mjs";
import { ExitError, main, preparePlugin } from "./lib/plugin.mjs";
import { EXIT } from "./lib/preview-pure.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { path: { type: "string" }, scratch: { type: "string" }, "no-build": { type: "boolean" }, json: { type: "boolean" } },
});

await main(async () => {
  const log = (m) => console.error(`[plugin:restart] ${m}`);
  const { plugin } = await preparePlugin({ id: positionals[0], pathArg: values.path, noBuild: values["no-build"], log });
  const host = requireHost();
  const scratch = values.scratch ?? (await readLock(host))?.scratch;
  if (!scratch) throw new ExitError("No running instance to restart (start one with: npm run plugin:preview -- --detach)", EXIT.USAGE);
  const launch = await restartInstance(host, scratch, plugin.dir);
  if (values.json) console.log(JSON.stringify(launch));
  else console.error(`restarted ${launch.url} (scratch kept: ${launch.scratch})`);
});
