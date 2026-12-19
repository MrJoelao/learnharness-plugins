#!/usr/bin/env node
/**
 * Generate shared/sdk from LearnHarness source contracts and sync it into all
 * plugin workspaces that depend on "learnharness-plugin-api": "file:.sdk".
 *
 * Usage:
 *   node scripts/sync-sdk.mjs [--from-learnharness <path>]
 *
 * Environment:
 *   LEARNHARNESS_PATH  Path to the LearnHarness repository (defaults to ../learnharness,
 *                      then the host prepared by `npm run plugin:setup`)
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveHost } from "../harness/lib/host.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function parseLearnHarnessPath(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--from-learnharness") {
      const value = argv[i + 1];
      if (!value) {
        console.error("Error: --from-learnharness requires a path argument.");
        process.exit(1);
      }
      return path.resolve(process.cwd(), value);
    }
    if (arg.startsWith("--from-learnharness=")) {
      const value = arg.slice("--from-learnharness=".length);
      if (!value) {
        console.error("Error: --from-learnharness requires a path argument.");
        process.exit(1);
      }
      return path.resolve(process.cwd(), value);
    }
  }
  if (process.env.LEARNHARNESS_PATH) {
    return path.resolve(process.cwd(), process.env.LEARNHARNESS_PATH);
  }
  const sibling = path.resolve(repoRoot, "../learnharness");
  if (fs.existsSync(sibling)) return sibling;
  const host = resolveHost();
  if (host?.status.level === "error") {
    console.error(`Error: the prepared host is unusable: ${host.status.message}. Run: ${host.status.hint}`);
    process.exit(1);
  }
  return host?.dir ?? sibling;
}

function usesLocalSdk(pkg) {
  const sections = [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies, pkg.optionalDependencies];
  return sections.some((deps) => deps && deps["learnharness-plugin-api"] === "file:.sdk");
}

function discoverSdkWorkspaces() {
  const rootPkgPath = path.join(repoRoot, "package.json");
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8"));
  const workspaces = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : [];
  const targets = [];

  for (const ws of workspaces) {
    const wsDir = path.resolve(repoRoot, ws);
    const wsPkgPath = path.join(wsDir, "package.json");
    if (!fs.existsSync(wsPkgPath)) continue;
    const wsPkg = JSON.parse(fs.readFileSync(wsPkgPath, "utf8"));
    if (usesLocalSdk(wsPkg)) {
      targets.push({ name: ws, dir: wsDir });
    }
  }

  return targets;
}

const learnHarnessRoot = parseLearnHarnessPath(process.argv.slice(2));
const buildTypesScript = path.join(learnHarnessRoot, "scripts", "build-plugin-types.mjs");
if (!fs.existsSync(buildTypesScript)) {
  console.error(`Error: LearnHarness build-plugin-types.mjs not found at: ${buildTypesScript}`);
  console.error("Set LEARNHARNESS_PATH or pass --from-learnharness <path>.");
  process.exit(1);
}

const sharedSdkDir = path.join(repoRoot, "shared", "sdk");
fs.rmSync(sharedSdkDir, { recursive: true, force: true });

console.log(`Generating SDK into ${path.relative(repoRoot, sharedSdkDir)} from ${learnHarnessRoot}...`);
const result = spawnSync(process.execPath, [buildTypesScript, sharedSdkDir], {
  cwd: learnHarnessRoot,
  stdio: "inherit"
});

if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: learnHarnessRoot, encoding: "utf8" });
const stampPath = path.join(repoRoot, "harness", "sdk-source.json");
if (head.status === 0) {
  fs.writeFileSync(stampPath, `${JSON.stringify({ commit: head.stdout.trim() }, null, 2)}\n`);
  console.log(`Recorded SDK source commit ${head.stdout.trim().slice(0, 12)} in harness/sdk-source.json`);
} else fs.rmSync(stampPath, { force: true });

const workspaces = discoverSdkWorkspaces();
for (const ws of workspaces) {
  const destSdkDir = path.join(ws.dir, ".sdk");
  fs.rmSync(destSdkDir, { recursive: true, force: true });
  fs.cpSync(sharedSdkDir, destSdkDir, { recursive: true });
  console.log(`Synced SDK -> ${ws.name}/.sdk`);
}

console.log(`Done. Synced ${workspaces.length} workspace(s).`);
