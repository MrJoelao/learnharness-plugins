import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { sshKeepAliveArgs } from "../src/backend/target-exec.ts";

const skip = process.platform === "win32";
const profile = { host: "host", port: 22, username: "me" };
const DEFAULTS = ["-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3"];

/** A fake ssh whose `-G` answers with the given effective configuration. */
async function effectiveConfig(t: TestContext, body: string) {
  const bin = await mkdtemp(join(tmpdir(), "shelldesk-ssh-g-"));
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  t.after(async () => { process.env.PATH = path; await rm(bin, { recursive: true, force: true }); });
  await writeFile(join(bin, "ssh"), `#!/bin/sh\n[ "$1" = "-G" ] || exit 2\n${body}\n`);
  await chmod(join(bin, "ssh"), 0o755);
}

const config = (interval: number, count: number) => `printf 'user me\\nserveraliveinterval ${interval}\\nserveralivecountmax ${count}\\n'`;

test("without user keepalives, a dead SSH session is detected after 90 seconds", { skip }, async (t) => {
  await effectiveConfig(t, config(0, 3));
  assert.deepEqual(await sshKeepAliveArgs(profile), DEFAULTS);
});

test("a stricter keepalive from ssh_config is left alone", { skip }, async (t) => {
  await effectiveConfig(t, config(10, 3));
  assert.deepEqual(await sshKeepAliveArgs(profile), []);
});

test("a looser keepalive from ssh_config is tightened", { skip }, async (t) => {
  await effectiveConfig(t, config(300, 3));
  assert.deepEqual(await sshKeepAliveArgs(profile), DEFAULTS);
});

test("a client that cannot report its configuration gets the defaults", { skip }, async (t) => {
  await effectiveConfig(t, "exit 255");
  assert.deepEqual(await sshKeepAliveArgs(profile), DEFAULTS);
});
