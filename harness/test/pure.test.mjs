import test from "node:test";
import assert from "node:assert/strict";
import { compareVersions, parsePin, parseSetupArgs, satisfies, staleReasons, summarizeSdkDiff } from "../lib/pure.mjs";

const pin = { repository: "https://x/y.git", ref: "main", commit: "a".repeat(40), node: ">=26" };

test("parsePin accepts a valid pin and rejects bad ones", () => {
  assert.deepEqual(parsePin(pin), pin);
  assert.throws(() => parsePin({ ...pin, commit: "abc" }), /40-char/);
  assert.throws(() => parsePin({ ...pin, node: "" }), /node/);
  assert.throws(() => parsePin(null), /object/);
});

test("satisfies handles comparators and alternatives", () => {
  assert.equal(satisfies("26.1.0", ">=26"), true);
  assert.equal(satisfies("24.13.0", ">=26"), false);
  assert.equal(satisfies("22.0.0", ">=20 <23"), true);
  assert.equal(satisfies("23.0.0", ">=20 <23"), false);
  assert.equal(satisfies("18.0.0", ">=20 || <19"), true);
  assert.equal(compareVersions("0.8.6", "0.10.0"), -1);
});

const env = { commit: pin.commit, nodeVersion: "v26.1.0", platform: "linux", arch: "x64", modulesAbi: "147", lockfileHash: "h" };

test("staleReasons: ready, minor node bump ignored, changes detected", () => {
  assert.deepEqual(staleReasons({ ...env }, env), []);
  assert.deepEqual(staleReasons({ ...env, nodeVersion: "v26.9.9" }, env), []);
  assert.deepEqual(staleReasons(null, env), ["not prepared"]);
  assert.deepEqual(staleReasons({ ...env, nodeVersion: "v24.0.0", modulesAbi: "137", lockfileHash: "z" }, env), ["node ABI", "node major", "lockfile"]);
  assert.deepEqual(staleReasons({ ...env, platform: "darwin" }, env), ["platform"]);
});

test("summarizeSdkDiff", () => {
  assert.equal(summarizeSdkDiff({ a: "1" }, { a: "1" }).inSync, true);
  assert.deepEqual(summarizeSdkDiff({ a: "1", b: "1", c: "1" }, { a: "2", c: "1", d: "1" }), { inSync: false, added: ["d"], removed: ["b"], changed: ["a"] });
});

test("parseSetupArgs", () => {
  assert.equal(parseSetupArgs([], {}).host, null);
  assert.equal(parseSetupArgs([], { LH_HOST_DIR: "/h" }).host, "/h");
  assert.equal(parseSetupArgs(["--pinned"], { LH_HOST_DIR: "/h" }).host, null);
  assert.deepEqual(parseSetupArgs(["--host=/p", "--in-place", "--json"], {}), { json: true, pinned: false, inPlace: true, host: "/p", pin: null });
  assert.throws(() => parseSetupArgs(["--in-place"], {}), /requires --host/);
  assert.throws(() => parseSetupArgs(["--wat"], {}), /Unknown/);
});
