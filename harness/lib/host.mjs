/** Host checkout management for the plugin dev harness (I/O layer). */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parsePin, staleReasons } from "./pure.mjs";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const pinPath = path.join(repoRoot, "harness", "host.json");
export const cacheDir = path.join(repoRoot, ".cache", "host");
const bareDir = path.join(cacheDir, "git");
const currentPath = path.join(cacheDir, "current.json");
const MARKER = ".lh-harness-ready.json";

export const readPin = () => parsePin(JSON.parse(fs.readFileSync(pinPath, "utf8")));
export const writePin = (pin) => fs.writeFileSync(pinPath, `${JSON.stringify(parsePin(pin), null, 2)}\n`);

export function run(cmd, args, { cwd, quiet = false, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: env ?? process.env, encoding: "utf8", stdio: quiet ? "pipe" : ["ignore", 2, 2] });
  if (r.error) throw r.error;
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

export function git(args, opts = {}) {
  const r = run("git", args, { quiet: true, ...opts });
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
  return r.out;
}

const hasCommit = (gitDir, sha) => run("git", ["--git-dir", gitDir, "cat-file", "-e", `${sha}^{commit}`], { quiet: true }).ok;

function lockfileHash(dir) {
  const hash = crypto.createHash("sha256");
  const files = [path.join(dir, "package-lock.json")];
  const plugins = path.join(dir, "plugins");
  if (fs.existsSync(plugins)) {
    for (const e of fs.readdirSync(plugins).sort()) files.push(path.join(plugins, e, "package-lock.json"));
  }
  for (const f of files) if (fs.existsSync(f)) hash.update(f).update(fs.readFileSync(f));
  return hash.digest("hex");
}

export const currentEnv = (dir, commit) => ({
  commit,
  nodeVersion: process.version,
  platform: process.platform,
  arch: process.arch,
  modulesAbi: process.versions.modules,
  lockfileHash: lockfileHash(dir),
});

const markerPath = (dir) => path.join(dir, MARKER);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

const IN_PLACE_REQUIRED = ["node_modules", "node_modules/puppeteer-core", "scripts/ui/cli.mjs"];

/** An in-place host is the user's own checkout: it is only inspected, never installed into. */
export function isPrepared({ dir, commit, source }) {
  if (source === "in-place") return IN_PLACE_REQUIRED.filter((f) => !fs.existsSync(path.join(dir, f))).map((f) => `${f} missing`);
  if (!fs.existsSync(path.join(dir, "node_modules"))) return ["node_modules missing"];
  return staleReasons(readJson(markerPath(dir)), currentEnv(dir, commit));
}

/** Import a script of the prepared host by absolute path (its exports are the single source for shared helpers). */
export const hostModule = (host, relative) => import(pathToFileURL(path.join(host.dir, relative)).href);

/** True when a launcher lock inside `dir` (its own lockPath) names a live pid. */
async function hasLiveLauncher(keepDir, dir) {
  const instance = await hostModule({ dir: keepDir }, "scripts/ui/instance.mjs");
  const held = instance.readLock(instance.lockPath(dir));
  return Boolean(held && instance.isPidAlive(held.pid));
}

/** Local-host worktrees are keyed by commit: drop the ones for older commits, unless a preview runs from them. */
async function pruneLocalWorktrees(keepDir, log) {
  if (!fs.existsSync(cacheDir)) return;
  for (const name of fs.readdirSync(cacheDir)) {
    const dir = path.join(cacheDir, name);
    if (!name.startsWith("local-") || dir === keepDir) continue;
    if (await hasLiveLauncher(keepDir, dir)) {
      log(`keeping local host worktree ${name}: a preview is still running from it`);
      continue;
    }
    log(`removing old local host worktree ${name}`);
    if (!run("git", ["--git-dir", bareDir, "worktree", "remove", "--force", dir], { quiet: true }).ok) fs.rmSync(dir, { recursive: true, force: true });
  }
  run("git", ["--git-dir", bareDir, "worktree", "prune"], { quiet: true });
}

function ensureBare(pin, log) {
  if (fs.existsSync(path.join(bareDir, "HEAD"))) return;
  log(`cloning ${pin.repository} (blobless)`);
  fs.rmSync(bareDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  git(["clone", "--bare", "--filter=blob:none", pin.repository, bareDir]);
}

function ensureCommit(commit, from, log) {
  if (hasCommit(bareDir, commit)) return;
  log(`fetching ${commit.slice(0, 12)} from ${from}`);
  const r = run("git", ["--git-dir", bareDir, "fetch", from, commit]);
  if (!r.ok || !hasCommit(bareDir, commit)) throw new Error(`Could not fetch commit ${commit} from ${from}`);
}

function ensureWorktree(dir, commit, log) {
  const head = fs.existsSync(path.join(dir, ".git")) ? run("git", ["rev-parse", "HEAD"], { cwd: dir, quiet: true }) : null;
  if (head?.ok && head.out === commit) return;
  log(`checking out ${commit.slice(0, 12)} -> ${path.relative(repoRoot, dir)}`);
  fs.rmSync(dir, { recursive: true, force: true });
  run("git", ["--git-dir", bareDir, "worktree", "prune"], { quiet: true });
  git(["--git-dir", bareDir, "worktree", "add", "--detach", "--force", dir, commit]);
}

function install(dir, log) {
  log("npm ci (host)");
  if (!run("npm", ["ci"], { cwd: dir }).ok) throw new Error("npm ci failed in host");
  log("npm run plugins:setup (host)");
  if (!run("npm", ["run", "plugins:setup"], { cwd: dir }).ok) throw new Error("plugins:setup failed in host");
}

/**
 * Prepare a host and record it as current. Every step is skipped when already satisfied.
 * sel: {kind:"pinned"} | {kind:"local", path, inPlace}
 */
export async function prepareHost(sel, log = () => {}) {
  const pin = readPin();
  let host;
  if (sel.kind === "pinned") {
    ensureBare(pin, log);
    ensureCommit(pin.commit, pin.repository, log);
    host = { dir: path.join(cacheDir, pin.commit), commit: pin.commit, source: "pinned" };
    ensureWorktree(host.dir, host.commit, log);
  } else if (sel.inPlace) {
    const dir = path.resolve(sel.path);
    host = { dir, commit: git(["rev-parse", "HEAD"], { cwd: dir }), source: "in-place" };
  } else {
    const local = path.resolve(sel.path);
    const commit = git(["rev-parse", "HEAD"], { cwd: local });
    ensureBare(pin, log);
    ensureCommit(commit, local, log);
    host = { dir: path.join(cacheDir, `local-${commit.slice(0, 12)}`), commit, source: "local" };
    ensureWorktree(host.dir, commit, log);
    await pruneLocalWorktrees(host.dir, log);
    if (git(["status", "--porcelain"], { cwd: local })) log("note: uncommitted changes in the local host are NOT included (HEAD only); use --in-place");
  }
  const stale = isPrepared(host);
  if (stale.length && host.source === "in-place") {
    throw new Error(`In-place host ${host.dir} is not ready (${stale.join(", ")}). The harness never installs into your checkout; run there: npm ci && npm run plugins:setup`);
  }
  if (stale.length) {
    log(`install needed: ${stale.join(", ")}`);
    install(host.dir, log);
    fs.writeFileSync(markerPath(host.dir), `${JSON.stringify(currentEnv(host.dir, host.commit), null, 2)}\n`);
  } else log("host already prepared");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(currentPath, `${JSON.stringify({ ...host, pinCommit: pin.commit }, null, 2)}\n`);
  return host;
}

/** The host chosen by the last `plugin:setup` (else the pinned worktree); null when none exists. */
export function resolveHost() {
  const current = readJson(currentPath);
  if (current && fs.existsSync(current.dir)) return { dir: current.dir, commit: current.commit, source: current.source };
  const pinned = path.join(cacheDir, readPin().commit);
  return fs.existsSync(pinned) ? { dir: pinned, commit: readPin().commit, source: "pinned" } : null;
}

/** Chrome/Chromium for UI checks: CHROME_PATH, the host helper, then common install locations. */
export async function findChrome(hostDir) {
  if (process.env.CHROME_PATH) return fs.existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : null;
  try {
    const mod = await hostModule({ dir: hostDir }, "scripts/isolated-env.mjs");
    return mod.findChrome();
  } catch { /* host helper unavailable or found nothing: fall back */ }
  const fixed = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  const pw = path.join(os.homedir(), ".cache", "ms-playwright");
  const cached = fs.existsSync(pw)
    ? fs.readdirSync(pw).filter((d) => /^chromium-\d+$/.test(d)).flatMap((d) => ["chrome-linux/chrome", "chrome-linux64/chrome"].map((s) => path.join(pw, d, s)))
    : [];
  return [...fixed, ...cached].find((c) => fs.existsSync(c)) ?? null;
}
