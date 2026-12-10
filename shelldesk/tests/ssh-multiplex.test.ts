import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { test } from "node:test";
import { masterControlPath, openControlSocket } from "../src/backend/ssh-multiplex.ts";
import { buildSshTransportArgs } from "../src/backend/target-exec.ts";

const profile = { host: "127.0.0.1", port: 22, username: "me" };
const options = (args: string[]) => args.filter((_, index) => args[index - 1] === "-o");
const skip = process.platform === "win32";

test("the terminal's ssh is the master of a connection that ends with it", () => {
  const args = options(buildSshTransportArgs(profile, "/k", { interactive: true, controlPath: "/tmp/shd-x/s" }));
  for (const option of ["ControlMaster=auto", 'ControlPath="/tmp/shd-x/s"', "ControlPersist=no"]) {
    assert.ok(args.includes(option), `missing ${option} in ${args.join(" ")}`);
  }
  assert.equal(args.includes("ControlPath=none"), false);
});

test("a batch command joins a registered master and never becomes one", () => {
  const joined = options(buildSshTransportArgs(profile, "/k", { interactive: false, controlPath: "/tmp/shd-x/s" }));
  assert.ok(joined.includes("ControlMaster=no") && joined.includes('ControlPath="/tmp/shd-x/s"'), joined.join(" "));
  assert.ok(joined.includes("BatchMode=yes"));
  assert.ok(joined.includes("StrictHostKeyChecking=yes"), "the fallback connection stays pinned");

  for (const interactive of [true, false]) {
    const alone = options(buildSshTransportArgs(profile, "/k", { interactive }));
    assert.ok(alone.includes("ControlPath=none"), alone.join(" "));
    assert.equal(alone.some((option) => option.startsWith("ControlMaster=")), false);
  }
});

test("a control socket is private, registered for its connection and removed once", { skip }, async () => {
  const first = await openControlSocket("conn");
  assert.ok(first);
  const directory = first.path.slice(0, first.path.lastIndexOf("/"));
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(masterControlPath("conn"), first.path);
  assert.equal(masterControlPath("other"), undefined);

  // A newer terminal of the same connection replaces it; closing the older one keeps the newer.
  const second = await openControlSocket("conn");
  assert.ok(second);
  first.close();
  first.close();
  assert.equal(existsSync(directory), false);
  assert.equal(masterControlPath("conn"), second.path);
  second.close();
  assert.equal(masterControlPath("conn"), undefined);
});

test("Windows OpenSSH cannot multiplex, so nothing is shared there", async () => {
  assert.equal(await openControlSocket("conn", "win32"), undefined);
  assert.equal(masterControlPath("conn"), undefined);
});

test("ssh accepts the generated sharing options", { skip }, async () => {
  const socket = await openControlSocket("parse");
  assert.ok(socket);
  try {
    for (const interactive of [true, false]) {
      const args = buildSshTransportArgs(profile, "/k", { interactive, controlPath: socket.path });
      const dump = execFileSync("ssh", ["-F", "none", "-G", ...args.slice(0, -2), "me@localhost"], { encoding: "utf8" });
      assert.match(dump, new RegExp(`^controlpath ${socket.path}$`, "m"));
      assert.match(dump, new RegExp(`^controlmaster ${interactive ? "auto" : "false"}$`, "m"));
    }
  } finally {
    socket.close();
  }
});

test("a closing terminal leaves the connection's other live masters usable", { skip }, async () => {
  const key = "multiplex-live-masters";
  const a = await openControlSocket(key);
  const b = await openControlSocket(key);
  assert.ok(a && b);
  assert.equal(masterControlPath(key), b.path);
  b.close();
  assert.equal(masterControlPath(key), a.path);
  a.close();
  assert.equal(masterControlPath(key), undefined);
  a.close();
  b.close();
  assert.equal(masterControlPath(key), undefined);
});

test("closing the older terminal first keeps the newer master", { skip }, async () => {
  const key = "multiplex-older-first";
  const a = await openControlSocket(key);
  const b = await openControlSocket(key);
  assert.ok(a && b);
  a.close();
  assert.equal(masterControlPath(key), b.path);
  b.close();
  assert.equal(masterControlPath(key), undefined);
});
