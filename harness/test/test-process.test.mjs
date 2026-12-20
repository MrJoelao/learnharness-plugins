import assert from "node:assert/strict";
import test from "node:test";
import { parseTestSummary, spawnOwned } from "../lib/test-process.mjs";

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("parseTestSummary reads pass, skipped and todo counts separately", () => {
  assert.deepEqual(parseTestSummary("ℹ tests 3\nℹ pass 1\nℹ fail 0\nℹ skipped 1\nℹ todo 1\n"), { tests: 3, pass: 1, fail: 0, skipped: 1, todo: 1 });
  assert.deepEqual(parseTestSummary("ℹ tests 1\nℹ pass 0\nℹ skipped 1\n"), { tests: 1, pass: 0, fail: 0, skipped: 1, todo: 0 });
  assert.equal(parseTestSummary("nothing").tests, 0);
});

test("a helper holding the pipes after the leader exited is killed and the wait is bounded", async () => {
  const script = `const {spawn}=require("child_process");const h=spawn("sleep",["60"],{stdio:"inherit"});h.unref();console.log("HELPER "+h.pid);`;
  let out = "";
  const started = Date.now();
  const run = spawnOwned(process.execPath, ["-e", script], { cwd: process.cwd(), env: process.env, onData: (c) => { out += c; }, pipeGraceMs: 300 });
  const code = await run.result;
  const helper = Number(/HELPER (\d+)/.exec(out)?.[1]);
  assert.equal(code, 0);
  assert.ok(Date.now() - started < 5000, "must not wait for the helper's 60s");
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(helper && !alive(helper), "helper must be killed with the group");
});

test("stop signals the group even after the leader exited", async () => {
  const script = `const {spawn}=require("child_process");const h=spawn("sleep",["60"],{stdio:"inherit"});h.unref();console.log("HELPER "+h.pid);`;
  let out = "";
  const run = spawnOwned(process.execPath, ["-e", script], { cwd: process.cwd(), env: process.env, onData: (c) => { out += c; }, pipeGraceMs: 60_000 });
  await new Promise((r) => run.child.once("exit", r));
  await run.stop();
  const helper = Number(/HELPER (\d+)/.exec(out)?.[1]);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!alive(helper));
});
