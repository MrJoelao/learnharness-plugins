import test from "node:test";
import assert from "node:assert/strict";
import { classifyInstance, decideStart, hookTimeoutMs, planFree, restartBlocker, stopBlocker, withTimeout } from "../lib/lifecycle-pure.mjs";

const lock = { pid: 100, scratch: "/tmp/lh-run.a" };
const session = (mode, pid = 7) => ({ owner: { pid, mode }, plugin: "p", url: "http://localhost:3200" });
const probes = ({ alive = [100], groups = [], scratchExists = true } = {}) => ({ scratchExists, pidAlive: (p) => alive.includes(p), groupAlive: (p) => groups.includes(p) });
const classify = (over = {}, p = {}) => classifyInstance({ lock, session: session("detached"), ...probes(p), ...over });

test("classifyInstance: none, stale (dead pid, dead group, missing scratch), foreign, live", () => {
  assert.equal(classify({ lock: null }).state, "none");
  assert.equal(classify({}, { alive: [] }).state, "stale");
  assert.equal(classify({}, { scratchExists: false }).state, "stale");
  assert.equal(classify({}, { alive: [], groups: [100] }).state, "live", "leader dead but its group still runs: not stale");
  assert.equal(classify({ session: null }).state, "foreign");
  assert.equal(classify({ session: {} }).state, "legacy", "a session file without owner is never signalled");
  assert.match(decideStart(classify({ session: {} })).message, /kill -- -100; rm -rf \/tmp\/lh-run\.a/);
  assert.deepEqual(classify({}), { state: "live", scratch: lock.scratch, mode: "detached", plugin: "p", url: "http://localhost:3200", active: true });
});

test("classifyInstance: owner liveness matters for foreground and test-ui only", () => {
  assert.equal(classify({ session: session("foreground", 7) }, { alive: [100, 7] }).active, true);
  assert.equal(classify({ session: session("test-ui", 7) }, { alive: [100] }).active, false);
  assert.equal(classify({ session: session("detached", 7) }, { alive: [100] }).active, true);
});

test("decideStart: free, reap stale, refuse foreign always, refuse live unless replace", () => {
  assert.equal(decideStart({ state: "none" }).action, "proceed");
  assert.equal(decideStart(classify({}, { alive: [] })).action, "reap");
  const foreign = classify({ session: null });
  assert.equal(decideStart(foreign, { replace: true }).action, "refuse");
  const live = classify({});
  const refused = decideStart(live);
  assert.equal(refused.action, "refuse");
  assert.match(refused.message, /one instance per checkout.*plugin:stop.*--stop-preview/);
  assert.equal(decideStart(live, { replace: true }).action, "stop");
  assert.match(decideStart(classify({ session: session("foreground") }, { alive: [100, 7] })).message, /Ctrl\+C/);
  assert.throws(() => decideStart({ state: "weird" }));
});

test("decideStart --stop-preview: replaces a detached preview or an orphaned owner, never a live foreground or test-ui run", () => {
  const alive = { alive: [100, 7] };
  assert.equal(decideStart(classify({ session: session("detached") }), { replace: true }).action, "stop");
  for (const mode of ["foreground", "test-ui"]) {
    const live = decideStart(classify({ session: session(mode) }, alive), { replace: true });
    assert.equal(live.action, "refuse", `${mode} with a live owner`);
    assert.match(live.message, /another terminal.*only replaces a detached preview.*--force/);
    assert.equal(decideStart(classify({ session: session(mode) }, { alive: [100] }), { replace: true }).action, "stop", `${mode} whose owner is gone`);
  }
});

test("restartBlocker: only a live detached instance can be restarted", () => {
  assert.equal(restartBlocker(classify({})), null);
  assert.match(restartBlocker({ state: "none" }), /No running instance/);
  assert.match(restartBlocker(classify({}, { alive: [] })), /dead/);
  assert.match(restartBlocker(classify({ session: null })), /not started by this harness/);
  assert.match(restartBlocker(classify({ session: session("test-ui") })), /test-ui instance cannot be restarted/);
});

test("withTimeout: resolves, rejects with the label, passes errors through", async () => {
  assert.equal(await withTimeout(Promise.resolve(5), 1000, "x"), 5);
  await assert.rejects(withTimeout(new Promise(() => {}), 20, "scenario setup"), /scenario setup timed out after 0.02s/);
  await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 1000, "x"), /boom/);
});

test("hookTimeoutMs: env override, invalid values fall back", () => {
  assert.equal(hookTimeoutMs({}), 120_000);
  assert.equal(hookTimeoutMs({ LH_HARNESS_HOOK_TIMEOUT_MS: "500" }), 500);
  assert.equal(hookTimeoutMs({ LH_HARNESS_HOOK_TIMEOUT_MS: "abc" }), 120_000);
  assert.equal(hookTimeoutMs({ LH_HARNESS_HOOK_TIMEOUT_MS: "-1" }), 120_000);
});

test("stopBlocker: a live non-detached instance with a running owner needs --force", () => {
  const fg = classify({ session: session("foreground", 7) }, { alive: [100, 7] });
  assert.match(stopBlocker(fg), /another terminal.*--force/);
  assert.equal(stopBlocker(fg, { force: true }), null);
  assert.equal(stopBlocker(classify({ session: session("test-ui", 7) }, { alive: [100] })), null, "owner gone: nothing to protect");
  assert.equal(stopBlocker(classify({})), null, "detached");
  assert.equal(stopBlocker({ state: "none" }), null);
});

test("planFree: a refusal on any host wins and no reap/stop step is returned to run before it", () => {
  const stale = { host: { dir: "a" }, c: classify({}, { alive: [] }) };
  const live = { host: { dir: "b" }, c: classify({}) };
  const foreign = { host: { dir: "c" }, c: classify({ session: null }) };
  const refused = planFree([stale, live, foreign], { replace: true });
  assert.match(refused.refusal, /did not start/);
  const ok = planFree([stale, live], { replace: true });
  assert.equal(ok.refusal, null);
  assert.deepEqual(ok.steps.map((s) => [s.host.dir, s.action]), [["a", "reap"], ["b", "stop"]]);
});
