import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildSshTransportArgs, cdCommand } from "../src/backend/target-exec.ts";

const skip = process.platform === "win32";
const profile = { host: "127.0.0.1", port: 1, username: "me" };

test("everything from the destination on is behind “--”", () => {
  for (const interactive of [true, false]) {
    const args = buildSshTransportArgs(profile, "/k", { interactive });
    assert.deepEqual(args.slice(-2), ["--", "me@127.0.0.1"]);
  }
});

test("a remote command that looks like an ssh option does not run locally", { skip }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "shelldesk-transport-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marker = join(root, "ran-locally");
  // Real ssh, no user configuration, nothing listening on port 1.
  const result = spawnSync("ssh", [
    "-F", "none",
    ...buildSshTransportArgs(profile, join(root, "known_hosts"), { interactive: false }),
    `-oProxyCommand=touch ${marker}`,
  ], { timeout: 10_000 });
  assert.equal(result.status, 255, String(result.stderr));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await access(marker).then(() => true, () => false), false);
});

test("the initial directory reaches the remote shell literally", { skip }, async (t) => {
  // realpath: `pwd` prints the physical path and macOS temp dirs sit behind /var -> /private/var.
  const root = await realpath(await mkdtemp(join(tmpdir(), "shelldesk-cd-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["plain dir", "it's", "$(touch pwned)", "`id`", "$HOME", 'a"b\\c', "~"]) {
    await mkdir(join(root, name));
    const cwd = execFileSync("sh", ["-c", `${cdCommand(name)} && pwd`], { cwd: root, encoding: "utf8" });
    assert.equal(cwd, `${join(root, name)}\n`);
  }
  assert.equal(await access(join(root, "pwned")).then(() => true, () => false), false);
});
