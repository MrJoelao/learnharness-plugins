/** Plugin resolution, build, validation and harness.json loading (I/O layer). */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { childEnv } from "./preview-pure.mjs";
import { hostModule, repoRoot, resolveHost } from "./host.mjs";
import { EMPTY_HARNESS, EXIT, findDistLeaks, parseHarnessJson, selectPlugin } from "./preview-pure.mjs";
import { scanFrontendSource } from "./surfaces.mjs";

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** manifest.json in the plugin root, else in dist/ (fixtures keep only the built manifest). */
function readManifest(dir) {
  for (const file of [path.join(dir, "manifest.json"), path.join(dir, "dist", "manifest.json")]) {
    if (fs.existsSync(file)) return readJson(file);
  }
  return null;
}

export function workspacePlugins() {
  const root = readJson(path.join(repoRoot, "package.json"));
  return (root.workspaces ?? []).flatMap((ws) => {
    const dir = path.join(repoRoot, ws);
    const manifest = readManifest(dir);
    return manifest ? [{ id: manifest.id, dir }] : [];
  });
}

export function pluginAtPath(target) {
  const dir = path.resolve(target);
  const manifest = fs.existsSync(dir) ? readManifest(dir) : null;
  if (!manifest) throw new UsageError(`No manifest.json (or dist/manifest.json) in ${dir}`);
  return { id: manifest.id, dir };
}

export class UsageError extends Error {}

/**
 * Resolve the target plugin. Never prompts unless stdin is a TTY; otherwise lists the choices
 * and fails with a usage error (exit 2).
 */
export async function resolvePlugin({ id, pathArg, env = process.env, cwd = process.cwd() }) {
  if (pathArg) return pluginAtPath(pathArg);
  const plugins = workspacePlugins();
  const result = selectPlugin({ id, env, cwd, plugins });
  if (result.kind === "found") return result.plugin;
  const list = plugins.map((p, i) => `  ${i + 1}. ${p.id}  (${path.relative(repoRoot, p.dir)})`).join("\n");
  if (result.kind === "unknown") throw new UsageError(`Unknown plugin "${result.id}". Available:\n${list}`);
  if (process.stdin.isTTY && process.stderr.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const answer = await rl.question(`Which plugin?\n${list}\n> `);
    rl.close();
    const picked = plugins[Number(answer) - 1] ?? plugins.find((p) => p.id === answer.trim());
    if (picked) return picked;
  }
  throw new UsageError(`Specify a plugin: <plugin-id>, --path <dir> or LH_PLUGIN. Available:\n${list}`);
}

/** Load dev/harness.json (optional). Surfaces/scenarios stay declarative; modules load lazily. */
export function loadHarness(plugin, { secretEnv } = {}) {
  const file = path.join(plugin.dir, "dev", "harness.json");
  if (!fs.existsSync(file)) return { ...EMPTY_HARNESS, devDir: null };
  return { ...parseHarnessJson(readJson(file), { secretEnv }), devDir: path.join(plugin.dir, "dev") };
}

/** Resolve a "./relative" path declared in harness.json to a file inside dev/. */
export function devPath(harness, relative) {
  const full = path.resolve(harness.devDir, relative);
  if (!full.startsWith(`${harness.devDir}${path.sep}`)) throw new Error(`Path escapes dev/: ${relative}`);
  return full;
}

/** What the built bundle declares: the UI registrations its frontend source contains (static scan). */
export function inspectBundle(plugin) {
  const dist = path.join(plugin.dir, "dist");
  const manifestFile = path.join(dist, "manifest.json");
  const manifest = fs.existsSync(manifestFile) ? readJson(manifestFile) : (readManifest(plugin.dir) ?? {});
  const mainFile = manifest.main ? path.join(dist, manifest.main) : null;
  const source = mainFile && fs.existsSync(mainFile) ? fs.readFileSync(mainFile, "utf8") : "";
  return { name: manifest.name ?? plugin.id, scan: scanFrontendSource(source) };
}

/** Build the plugin when it has a build script. Returns an exit code (0 ok). */
export function buildPlugin(plugin, log) {
  const pkgFile = path.join(plugin.dir, "package.json");
  if (!fs.existsSync(pkgFile) || !readJson(pkgFile).scripts?.build) return 0;
  log(`building ${plugin.id}`);
  const r = spawnSync("npm", ["run", "build"], { cwd: plugin.dir, env: childEnv(), stdio: ["ignore", 2, 2] });
  return r.status === 0 ? 0 : EXIT.BUILD;
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).map(String);
}

/** Repo validator plus the dev-only-content-in-dist rule. Returns an exit code (0 ok). */
export function validateBundle(plugin, log) {
  log(`validating ${plugin.id}`);
  const r = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "validate-plugin.mjs"), plugin.dir], { env: childEnv(), encoding: "utf8" });
  if (r.status !== 0) {
    process.stderr.write(r.stdout ?? "");
    return EXIT.VALIDATE;
  }
  const leaks = findDistLeaks(listFiles(path.join(plugin.dir, "dist")));
  if (leaks.length) {
    process.stderr.write(`dev-only content leaked into dist/: ${leaks.join(", ")}\n`);
    return EXIT.VALIDATE;
  }
  return 0;
}

export function distDir(plugin) {
  return path.join(plugin.dir, "dist");
}

export class ExitError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Resolve, load harness.json, build and validate. Throws ExitError with the contract's exit code. */
export async function preparePlugin({ id, pathArg, noBuild, log }) {
  let plugin;
  let harness;
  try {
    plugin = await resolvePlugin({ id, pathArg });
    const host = resolveHost();
    const secretEnv = host ? (await hostModule(host, "scripts/isolated-env.mjs").catch(() => null))?.AMBIENT_SECRET_ENV : undefined;
    harness = loadHarness(plugin, { secretEnv });
  } catch (error) {
    throw new ExitError(error.message, error instanceof UsageError ? EXIT.USAGE : EXIT.VALIDATE);
  }
  if (!noBuild && buildPlugin(plugin, log) !== 0) throw new ExitError(`Build failed for ${plugin.id}`, EXIT.BUILD);
  if (validateBundle(plugin, log) !== 0) throw new ExitError(`Validation failed for ${plugin.id}`, EXIT.VALIDATE);
  return { plugin, harness, bundle: inspectBundle(plugin) };
}

/** Run a CLI body: ExitError and HostError become a message plus their exit code. */
export async function main(body) {
  try {
    await body();
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(error.exitCode ?? 1);
  }
}
