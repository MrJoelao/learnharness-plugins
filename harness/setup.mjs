#!/usr/bin/env node
/**
 * Prepare the LearnHarness host used to develop and test plugins. Idempotent.
 *
 *   npm run plugin:setup [-- --pinned | --host <path> [--in-place] | --pin <sha|ref>] [--json]
 *
 * Env: LH_HOST_DIR  same as --host.
 */
import { prepareHost, readPin, writePin, git } from "./lib/host.mjs";
import { parseSetupArgs, satisfies } from "./lib/pure.mjs";

const out = (...a) => console.error(...a);
try {
  const opts = parseSetupArgs(process.argv.slice(2), process.env);
  const log = opts.json ? () => {} : (m) => out(`[plugin:setup] ${m}`);
  const previousPin = readPin();
  if (opts.pin) {
    const pin = previousPin;
    const isSha = /^[0-9a-f]{40}$/.test(opts.pin);
    const commit = isSha ? opts.pin : git(["ls-remote", pin.repository, opts.pin]).split(/\s+/)[0];
    if (!commit) throw new Error(`Cannot resolve ref ${opts.pin} on ${pin.repository}`);
    writePin({ ...pin, commit, ref: isSha ? pin.ref : opts.pin });
    log(`pin updated -> ${commit}`);
  }
  const pin = readPin();
  if (!satisfies(process.versions.node, pin.node)) {
    throw new Error(`Node ${process.versions.node} does not satisfy host requirement ${pin.node}`);
  }
  let host;
  try {
    host = await prepareHost(opts.host ? { kind: "local", path: opts.host, inPlace: opts.inPlace } : { kind: "pinned" }, log);
  } catch (error) {
    if (opts.pin) {
      writePin(previousPin);
      log(`pin restored to ${previousPin.commit} (the new one could not be prepared)`);
    }
    throw error;
  }
  log(`host: ${host.source} ${host.commit.slice(0, 12)} at ${host.dir}`);
  if (opts.json) console.log(JSON.stringify(host));
  else console.log(host.dir);
} catch (error) {
  out(`[plugin:setup] ${error.message}`);
  process.exit(1);
}
