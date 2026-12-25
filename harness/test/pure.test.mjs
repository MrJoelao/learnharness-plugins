import test from "node:test";
import assert from "node:assert/strict";
import { classifyHost, compareVersions, describeHost, isOwnedWorktreeName, isStrictlyInside, nativeAddonWarning, parsePin, parseSetupArgs, satisfies, sdkStampVerdict, staleReasons, summarizeSdkDiff } from "../lib/pure.mjs";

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

const other = "b".repeat(40);
const rec = (over) => ({ dir: "/c/x", commit: pin.commit, source: "pinned", ...over });

test("classifyHost: pinned host follows harness/host.json, never silently stale", () => {
  assert.equal(classifyHost({ pin, current: rec(), dirExists: true }).level, "ok");
  const stale = classifyHost({ pin, current: rec({ commit: other }), dirExists: true });
  assert.deepEqual([stale.state, stale.level, stale.mode], ["stale-pin", "error", "pinned"]);
  assert.match(stale.hint, /plugin:setup/);
  assert.equal(classifyHost({ pin, current: rec(), dirExists: false }).state, "missing");
  assert.equal(classifyHost({ pin, current: null, dirExists: false }).state, "missing");
  assert.equal(classifyHost({ pin, current: null, dirExists: true }).mode, "pinned");
});

test("classifyHost: local and in-place hosts ignore the pin; local warns when the checkout moved", () => {
  const local = rec({ source: "local", commit: other, origin: "/me/lh" });
  assert.equal(classifyHost({ pin, current: local, dirExists: true, originHead: other }).level, "ok");
  assert.equal(classifyHost({ pin, current: local, dirExists: true }).level, "ok");
  const moved = classifyHost({ pin, current: local, dirExists: true, originHead: "c".repeat(40) });
  assert.deepEqual([moved.state, moved.level], ["origin-moved", "warn"]);
  assert.match(moved.hint, /--host \/me\/lh/);
  const inPlace = classifyHost({ pin, current: rec({ source: "in-place", commit: other }), dirExists: true, originHead: "c".repeat(40) });
  assert.deepEqual([inPlace.level, inPlace.commit], ["ok", "c".repeat(40)]);
});

test("cache ownership: only commit worktrees are deletable, only strictly inside the cache", () => {
  assert.equal(isOwnedWorktreeName(pin.commit), true);
  assert.equal(isOwnedWorktreeName("local-aaaaaaaaaaaa"), true);
  for (const n of ["git", "current.json", "agent-browser.json", "local-", "../x"]) assert.equal(isOwnedWorktreeName(n), false);
  assert.equal(isStrictlyInside("/r/.cache/host", "/r/.cache/host/git"), true);
  assert.equal(isStrictlyInside("/r/.cache/host", "/r/.cache/host"), false);
  assert.equal(isStrictlyInside("/r/.cache/host", "/r/.cache/hostile"), false);
  assert.equal(isStrictlyInside("/r/.cache/host", "/home/me/learnharness"), false);
  assert.equal(isStrictlyInside("/r/.cache/host", "/r/.cache/host/../../x"), false);
});

test("sdkStampVerdict and describeHost", () => {
  assert.equal(sdkStampVerdict(null, pin.commit).level, "info");
  assert.equal(sdkStampVerdict({ commit: pin.commit }, pin.commit).level, "ok");
  assert.equal(sdkStampVerdict({ commit: other }, pin.commit).level, "warn");
  assert.equal(describeHost({ source: "local", commit: other, dir: "/d" }), `local ${"b".repeat(12)} (/d)`);
});

test("nativeAddonWarning ignores intentionally shipped prebuilds and flags compiled addons", () => {
  const ctx = { here: "linux-x64", abi: "147" };
  assert.equal(nativeAddonWarning(["vendor/node-pty/prebuilds/darwin-arm64/pty.node", "vendor/node-pty/prebuilds/win32-x64/conpty.node"], ctx), null);
  const w = nativeAddonWarning(["vendor/node-pty/build/Release/pty.node", "vendor/node-pty/prebuilds/darwin-x64/pty.node"], ctx);
  assert.match(w.detail, /1 compiled/);
  assert.match(w.detail, /build\/Release\/pty\.node/);
  assert.doesNotMatch(w.detail, /darwin/);
});
