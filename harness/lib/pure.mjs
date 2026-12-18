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
