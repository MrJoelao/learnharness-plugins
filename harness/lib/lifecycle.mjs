/** Instance lifecycle shared by preview, restart, stop and test:ui: classify the checkout's instance, free it, stop it. */
import fs from "node:fs";
import { closeBrowserSession, readLock, readSession, stopInstance } from "./launcher.mjs";
import { candidateHosts, hostModule } from "./host.mjs";
import { classifyInstance, planFree } from "./lifecycle-pure.mjs";
import { EXIT } from "./preview-pure.mjs";
import { runStoredTeardown } from "./scenario.mjs";
import { ExitError } from "./plugin.mjs";

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Current instance of this checkout's host lock, judged by real process and file probes. */
export async function inspectInstance(host) {
  const lock = await readLock(host);
  const session = lock ? readSession(lock.scratch) : null;
  return { lock, session, ...classifyInstance({ lock, session, scratchExists: !!lock && fs.existsSync(lock.scratch), pidAlive, groupAlive }) };
}

/** Remove the leftovers of a dead instance (lock, scratch) without signalling any process: nothing of it runs. */
export async function reapStale(host, c) {
  const instance = await hostModule(host, "scripts/ui/instance.mjs");
  closeBrowserSession(host, c.scratch);
  instance.releaseLock(instance.lockPath(host.dir), c.scratch);
  fs.rmSync(c.scratch, { recursive: true, force: true });
}

/**
 * Stop an instance the harness owns: scenario teardown (failure reported, cleanup continues), the harness's
 * browser session, then the host's own stop. Returns {code, teardownError}; code is the host stop's exit code.
 */
export async function stopOwned(host, c, log) {
  const teardownError = await runStoredTeardown(c.session, log);
  closeBrowserSession(host, c.scratch);
  return { code: stopInstance(host, c.scratch), teardownError };
}

/**
 * Make the checkout free for a new instance, or throw an ExitError(CONFLICT) saying why not.
 * Looks at `host` and at every other harness-owned host worktree: a re-pin keeps the old worktree while a preview runs from it,
 * and a second instance next to it would break the one-instance-per-checkout rule.
 * Returns the failure of a replaced instance's scenario teardown (or null): the caller must surface it.
 */
export async function ensureFree(host, { replace = false, log }) {
  const hosts = [host, ...candidateHosts().filter((o) => o.dir !== host.dir)];
  const inspected = await Promise.all(hosts.map(async (h) => ({ host: h, c: await inspectInstance(h) })));
  const { refusal, steps } = planFree(inspected, { replace });
  if (refusal) throw new ExitError(refusal, EXIT.CONFLICT);
  let teardownError = null;
  for (const { host: h, c, action, message } of steps) {
    log(message);
    if (action === "reap") await reapStale(h, c);
    else {
      const stopped = await stopOwned(h, c, log);
      if (stopped.code !== 0) throw new ExitError(`could not stop the running instance (exit ${stopped.code})`, EXIT.CONFLICT);
      teardownError ??= stopped.teardownError;
    }
  }
  return teardownError;
}

/** The host a recorded instance runs from: the current one first, then every other harness-owned worktree (the pin may have moved since). */
export async function findInstance() {
  for (const host of candidateHosts()) {
    const c = await inspectInstance(host);
    if (c.state !== "none") return { host, c };
  }
  return { host: candidateHosts()[0] ?? null, c: { state: "none" } };
}
