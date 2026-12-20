/** Pure helpers for the plugin dev harness: no I/O, unit-tested in harness/test. */

const SHA = /^[0-9a-f]{40}$/;

export function parsePin(value) {
  if (!value || typeof value !== "object") throw new Error("host.json must be an object");
  for (const key of ["repository", "ref", "commit", "node"]) {
    if (typeof value[key] !== "string" || !value[key]) throw new Error(`host.json: "${key}" must be a non-empty string`);
  }
  if (!SHA.test(value.commit)) throw new Error('host.json: "commit" must be a 40-char lowercase sha');
  return { repository: value.repository, ref: value.ref, commit: value.commit, node: value.node };
}

export function parseVersion(text) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(text).trim());
  if (!match) throw new Error(`Invalid version: ${text}`);
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** Supports comparators (>=, >, <=, <, =) joined by spaces, alternatives with "||". */
export function satisfies(version, range) {
  return range.split("||").some((set) =>
    set.trim().split(/\s+/).filter(Boolean).every((token) => {
      const [, op = "=", v] = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
      const cmp = compareVersions(version, v);
      return { ">=": cmp >= 0, ">": cmp > 0, "<=": cmp <= 0, "<": cmp < 0, "=": cmp === 0 }[op];
    }),
  );
}

/** Which marker fields differ from the expected environment (empty list = ready). */
export function staleReasons(marker, expected) {
  if (!marker) return ["not prepared"];
  const reasons = [];
  if (marker.commit !== expected.commit) reasons.push("commit");
  if (marker.platform !== expected.platform) reasons.push("platform");
  if (marker.arch !== expected.arch) reasons.push("arch");
  if (marker.modulesAbi !== expected.modulesAbi) reasons.push("node ABI");
  if (parseVersion(marker.nodeVersion)[0] !== parseVersion(expected.nodeVersion)[0]) reasons.push("node major");
  if (marker.lockfileHash !== expected.lockfileHash) reasons.push("lockfile");
  return reasons;
}

/** Diff two {relativePath: hash} maps. */
export function summarizeSdkDiff(expected, actual) {
  const added = Object.keys(actual).filter((f) => !(f in expected)).sort();
  const removed = Object.keys(expected).filter((f) => !(f in actual)).sort();
  const changed = Object.keys(actual).filter((f) => f in expected && expected[f] !== actual[f]).sort();
  return { inSync: !added.length && !removed.length && !changed.length, added, removed, changed };
}

/** Setup CLI flags -> host selection. */
export function parseSetupArgs(argv, env = {}) {
  const opts = { json: false, pinned: false, inPlace: false, host: env.LH_HOST_DIR || null, pin: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (!next) throw new Error(`${arg} requires a value`);
      return next;
    };
    if (arg === "--json") opts.json = true;
    else if (arg === "--pinned") opts.pinned = true;
    else if (arg === "--in-place") opts.inPlace = true;
    else if (arg === "--host") opts.host = value();
    else if (arg.startsWith("--host=")) opts.host = arg.slice(7);
    else if (arg === "--pin") opts.pin = value();
    else if (arg.startsWith("--pin=")) opts.pin = arg.slice(6);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (opts.pinned) opts.host = null;
  if (opts.inPlace && !opts.host) throw new Error("--in-place requires --host <path> (or LH_HOST_DIR)");
  return opts;
}

/**
 * Judge the recorded host selection against the pin and the world.
 * current: contents of .cache/host/current.json (or null); originHead: live HEAD of the user's checkout
 * for local/in-place hosts (null when unreadable). Returns {mode, commit, level, state, message, hint}.
 * level "error" means the host must not be used.
 */
export function classifyHost({ pin, current, dirExists, originHead = null }) {
  const SETUP = "npm run plugin:setup";
  if (!current) {
    return dirExists
      ? { mode: "pinned", commit: pin.commit, level: "ok", state: "ok", message: "pinned host (no setup record)" }
      : { mode: null, commit: null, level: "error", state: "missing", message: "no host prepared", hint: SETUP };
  }
  const base = { mode: current.source, commit: current.commit };
  if (!dirExists) return { ...base, level: "error", state: "missing", message: `host directory is gone: ${current.dir}`, hint: SETUP };
  if (current.source === "pinned") {
    return current.commit === pin.commit
      ? { ...base, level: "ok", state: "ok", message: "pinned host matches harness/host.json" }
      : { ...base, level: "error", state: "stale-pin", message: `cached host ${current.commit.slice(0, 12)} is not the pinned ${pin.commit.slice(0, 12)} (harness/host.json changed)`, hint: `${SETUP} -- --pinned` };
  }
  if (current.source === "in-place") return { ...base, commit: originHead ?? current.commit, level: "ok", state: "ok", message: "in-place host (your checkout, used as is)" };
  if (originHead && originHead !== current.commit) {
    return { ...base, level: "warn", state: "origin-moved", message: `your checkout moved to ${originHead.slice(0, 12)}; the cached worktree is ${current.commit.slice(0, 12)}`, hint: `${SETUP} -- --host ${current.origin ?? "<path>"}` };
  }
  return { ...base, level: "ok", state: "ok", message: "local host (worktree of your checkout at the commit recorded by setup)" };
}

/** One-line host identity for doctor and preview output. */
export const describeHost = (host) => `${host.source} ${host.commit.slice(0, 12)}${host.dir ? ` (${host.dir})` : ""}`;

/** Cache entries the harness created and may delete (commit worktrees and local-* worktrees); never "git" or user paths. */
export const isOwnedWorktreeName = (name) => /^[0-9a-f]{40}$/.test(name) || /^local-[0-9a-f]{12}$/.test(name);

/** True when `child` is strictly inside `parent` (both absolute, already resolved). */
export function isStrictlyInside(parent, child) {
  const rel = pathRelative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/");
}
function pathRelative(a, b) {
  const x = a.split("/").filter(Boolean);
  const y = b.split("/").filter(Boolean);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
  return [...x.slice(i).map(() => ".."), ...y.slice(i)].join("/");
}

/** Compare the commit the repo's SDK was synced from with the selected host. stamp: {commit} or null. */
export function sdkStampVerdict(stamp, hostCommit) {
  if (!stamp?.commit) return { level: "info", message: "no sync stamp (run sdk:sync to record the source commit)" };
  return stamp.commit === hostCommit
    ? { level: "ok", message: `synced from host ${hostCommit.slice(0, 12)}` }
    : { level: "warn", message: `shared/sdk was synced from ${stamp.commit.slice(0, 12)}, host is ${hostCommit.slice(0, 12)}` };
}

/**
 * Doctor verdict for the `.node` files of a built plugin (paths relative to dist/). Files under a `prebuilds/` directory are
 * shipped for every platform on purpose (the addon loader picks the right one at runtime); only the others (e.g. build/Release)
 * are compiled for the machine that built the plugin. Returns null when there is nothing to warn about.
 */
export function nativeAddonWarning(files, { here, abi }) {
  const compiled = files.filter((f) => !f.split(/[\\/]/).includes("prebuilds"));
  if (!compiled.length) return null;
  return { detail: `${compiled.length} compiled .node file(s) in dist (this machine: ${here}, ABI ${abi}); they only load on the OS/ABI that built them: ${compiled.join(", ")}`, hint: "rebuild on the target OS/Node with: npm run build" };
}
