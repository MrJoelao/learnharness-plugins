/** Run the plugin's `node --test` process as an owned process group, with a bounded wait for its output pipes. */
import { spawn } from "node:child_process";

const killGroup = (child, signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };

/** Counts printed by the node test runner's summary (`ℹ tests 3`, `ℹ pass 2`, ...). */
export function parseTestSummary(out) {
  const n = (name) => Number(new RegExp(`^ℹ ${name} (\\d+)`, "m").exec(out)?.[1] ?? 0);
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped: n("skipped"), todo: n("todo") };
}

/**
 * Spawn `command` detached (its own process group). `result` resolves with the leader's exit code once its pipes closed;
 * if a helper outlives the leader and keeps the pipes open, the group is killed after `pipeGraceMs`.
 * `stop()` always signals the whole group (SIGTERM, then SIGKILL after `killAfterMs`), even if the leader already exited.
 */
export function spawnOwned(command, args, { cwd, env, onData, pipeGraceMs = 5000, killAfterMs = 5000 }) {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (c) => onData?.(c));
  const result = new Promise((resolve) => {
    let code = null;
    let grace;
    const done = () => { clearTimeout(grace); resolve(code ?? 1); };
    child.on("exit", (c) => {
      code = c ?? 1;
      grace = setTimeout(() => {
        killGroup(child, "SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
        done();
      }, pipeGraceMs);
    });
    child.on("close", (c) => { code = c ?? code ?? 1; done(); });
  });
  const stop = async () => {
    killGroup(child, "SIGTERM");
    const timer = setTimeout(() => killGroup(child, "SIGKILL"), killAfterMs);
    await result;
    clearTimeout(timer);
  };
  return { child, result, stop };
}
