/** Pure decisions for the instance lifecycle (one instance per checkout): no I/O, unit-tested in harness/test. */

/**
 * What the host lock of this checkout currently points at.
 *   none     no lock
 *   stale    the lock's process is gone (or its scratch is): nothing runs, only leftovers
 *   foreign  something runs that the harness did not start (no harness session record): never touched
 *   legacy   a harness-session.json without `owner` (written by an older harness): not signalled, see legacyMessage
 *   live     a harness-owned instance; `mode` is how it was started, `active` says whether its owner process is still running
 * lock: host lock record {pid, scratch}; session: harness-session.json content or null; probes: injected process/fs checks.
 */
export function classifyInstance({ lock, session, scratchExists, pidAlive, groupAlive }) {
  if (!lock) return { state: "none" };
  if (!scratchExists) return { state: "stale", reason: "its scratch directory is gone", scratch: lock.scratch };
  if (!pidAlive(lock.pid) && !groupAlive(lock.pid)) return { state: "stale", reason: `its process ${lock.pid} is not running`, scratch: lock.scratch };
  if (session && !session.owner) return { state: "legacy", scratch: lock.scratch, pid: lock.pid };
  if (!session) return { state: "foreign", scratch: lock.scratch, pid: lock.pid };
  const { mode, pid } = session.owner;
  return { state: "live", scratch: lock.scratch, mode, plugin: session.plugin ?? null, url: session.url ?? null, active: mode === "detached" || pidAlive(pid) };
}

/** How to stop a legacy instance by hand: the harness never signals what it cannot prove it owns. */
export const legacyMessage = (c) => `the instance in this checkout (${c.scratch}, pid ${c.pid}) was started by an older harness (session file without owner); it is never signalled. Stop it by hand: kill -- -${c.pid}; rm -rf ${c.scratch}`;

const describe = (c) => `${c.plugin ? `preview of ${c.plugin}` : "instance"} (${c.mode}, ${c.scratch}${c.url ? `, ${c.url}` : ""})`;

/**
 * What a command that needs a free checkout (preview, test:ui) does about the current instance.
 * replace: the caller passed --stop-preview; it only replaces a detached preview (or an instance whose owner process is gone),
 * never a foreground preview or test:ui run that still lives in another terminal (that needs plugin:stop --force). Returns {action: "proceed" | "reap" | "stop" | "refuse", message}.
 */
export function decideStart(c, { replace = false } = {}) {
  switch (c.state) {
    case "none": return { action: "proceed" };
    case "stale": return { action: "reap", message: `found a dead instance (${c.reason}); cleaning up ${c.scratch}` };
    case "foreign": return { action: "refuse", message: `an instance this harness did not start is running in this checkout (${c.scratch}, pid ${c.pid}); it is never touched. Stop it yourself first` };
    case "legacy": return { action: "refuse", message: legacyMessage(c) };
    case "live": {
      const running = c.active && c.mode !== "detached";
      if (replace && !running) return { action: "stop", message: `stopping the running ${describe(c)} (scenario teardown runs, its data is deleted)` };
      if (running) return { action: "refuse", message: `a ${describe(c)} is running in another terminal: one instance per checkout. --stop-preview only replaces a detached preview; stop it there with Ctrl+C, or from here with npm run plugin:stop -- --force` };
      return { action: "refuse", message: `a ${describe(c)} is already running: one instance per checkout. Stop it first (npm run plugin:stop) or pass --stop-preview` };
    }
    default: throw new Error(`unknown instance state: ${c.state}`);
  }
}

/**
 * Decide for every inspected host before anything is touched: one refusal anywhere refuses the whole start.
 * Returns {refusal: message|null, steps: [{host, c, action, message}]} where steps are only the reap/stop actions.
 */
export function planFree(inspected, { replace = false } = {}) {
  const decided = inspected.map(({ host, c }) => ({ host, c, ...decideStart(c, { replace }) }));
  const refused = decided.find((d) => d.action === "refuse");
  return { refusal: refused?.message ?? null, steps: decided.filter((d) => d.action === "reap" || d.action === "stop") };
}

/**
 * `plugin:stop` on a live instance whose owner process (test:ui, foreground preview) still runs in another terminal
 * needs --force. Returns an error message or null.
 */
export function stopBlocker(c, { force = false } = {}) {
  if (c.state !== "live" || force || !c.active || c.mode === "detached") return null;
  return `a ${c.mode} instance is running in another terminal${c.plugin ? ` (preview of ${c.plugin})` : ""} (${c.scratch}); stop it there with Ctrl+C, or pass --force to stop it from here`;
}

/** `plugin:restart` only works on detached instances. Returns an error message or null. */
export function restartBlocker(c) {
  if (c.state === "none") return "No running instance to restart (start one with: npm run plugin:preview -- --detach)";
  if (c.state === "stale") return `The instance is dead (${c.reason}); run npm run plugin:stop, then start a new one`;
  if (c.state === "foreign") return "The running instance was not started by this harness; it is never touched";
  if (c.state === "legacy") return legacyMessage(c);
  return c.mode === "detached" ? null : `A ${c.mode} instance cannot be restarted; stop it and start one with: npm run plugin:preview -- --detach`;
}

/** Reject after `ms` so a hung scenario hook or test run cannot block cleanup. */
export function withTimeout(promise, ms, label) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export const HOOK_TIMEOUT_MS = 120_000;
export const hookTimeoutMs = (env = process.env) => {
  const n = Number(env.LH_HARNESS_HOOK_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : HOOK_TIMEOUT_MS;
};
