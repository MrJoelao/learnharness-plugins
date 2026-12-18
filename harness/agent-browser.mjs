#!/usr/bin/env node
/**
 * `npm run plugin:browser -- <agent-browser args>`: the prepared host's pinned Agent Browser, bound to the
 * running preview instance. Own session per instance, harness-owned config (no ~/.agent-browser/config.json),
 * allowlisted commands and flags, Chrome from findChrome, loopback QA URL for open/goto/navigate.
 */
import fs from "node:fs";
import { spawn } from "node:child_process";
import { findChrome, hostModule } from "./lib/host.mjs";
import { agentBrowserBin, agentBrowserConfig, cleanAgentEnv, readLock, requireHost, sessionName } from "./lib/launcher.mjs";
import { main } from "./lib/plugin.mjs";
import { checkBrowserArgs, EXIT } from "./lib/preview-pure.mjs";

const fail = (message) => Object.assign(new Error(message), { exitCode: EXIT.USAGE });

await main(async () => {
  const args = process.argv.slice(2);
  const checked = checkBrowserArgs(args);
  if (!checked.ok) throw fail(checked.reason);
  const host = requireHost();
  const lock = await readLock(host);
  if (!lock || !fs.existsSync(lock.scratch)) throw fail("No running preview instance. Start one: npm run plugin:preview -- <plugin> --detach");

  const guard = await hostModule(host, "scripts/ui/target-guard.mjs");
  for (const raw of checked.urls) {
    try {
      guard.assertAllowedTarget(raw);
    } catch (error) {
      throw fail(`refused target: ${error.message}`);
    }
  }

  const bin = agentBrowserBin(host);
  if (!fs.existsSync(bin)) throw fail("agent-browser is not installed in the host. Run: npm run plugin:setup");
  const chrome = await findChrome(host.dir);
  if (!chrome) throw fail("No Chrome/Chromium found. Set CHROME_PATH or run: npm run plugin:doctor");

  const env = cleanAgentEnv();
  env.AGENT_BROWSER_EXECUTABLE_PATH = chrome;
  if (process.platform === "linux") env.AGENT_BROWSER_ARGS = "--no-sandbox";
  const child = spawn(bin, ["--config", agentBrowserConfig(), "--session", sessionName(lock.scratch), ...args], { cwd: process.cwd(), env, stdio: "inherit" });
  child.on("close", (code) => process.exit(code ?? 1));
});
