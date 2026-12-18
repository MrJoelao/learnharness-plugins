#!/usr/bin/env node
/** Read-only environment check for plugin development. Exit 1 if a required check fails. */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isPrepared, readPin, repoRoot, resolveHost, run } from "./lib/host.mjs";
import { compareVersions, satisfies, summarizeSdkDiff } from "./lib/pure.mjs";

const json = process.argv.includes("--json");
const checks = [];
const add = (level, name, detail = "", hint = "") => checks.push({ level, name, detail, ...(hint && level !== "ok" && { hint }) });
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

function hashTree(root) {
  const map = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.name === "node_modules") continue;
      if (e.isDirectory()) walk(p);
      else map[path.relative(root, p)] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
    }
  };
  if (fs.existsSync(root)) walk(root);
  return map;
}

function listNative(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".node")).map(String);
}

async function findChrome(hostDir) {
  if (process.env.CHROME_PATH) return fs.existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : null;
  try {
    const mod = await import(pathToFileURL(path.join(hostDir, "scripts", "isolated-env.mjs")).href);
    return mod.findChrome();
  } catch { /* host helper unavailable or found nothing: fall back */ }
  const fixed = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  const pw = path.join(os.homedir(), ".cache", "ms-playwright");
  const cached = fs.existsSync(pw)
    ? fs.readdirSync(pw).filter((d) => /^chromium-\d+$/.test(d)).flatMap((d) => ["chrome-linux/chrome", "chrome-linux64/chrome"].map((s) => path.join(pw, d, s)))
    : [];
  return [...fixed, ...cached].find((c) => fs.existsSync(c)) ?? null;
}

const pin = readPin();

// Toolchain
add(satisfies(process.versions.node, pin.node) ? "ok" : "error", "node", `${process.versions.node} (pin requires ${pin.node})`);
add(run("git", ["--version"], { quiet: true }).ok ? "ok" : "error", "git");
add(fs.existsSync(path.join(repoRoot, "node_modules")) ? "ok" : "error", "root dependencies", "", "npm ci");

const host = resolveHost();
if (!host) {
  add("error", "host", "not prepared", "npm run plugin:setup");
} else {
  add("ok", "host", `${host.source} ${host.commit.slice(0, 12)} at ${host.dir}`);
  if (host.commit !== pin.commit) add("warn", "host vs pin", `host ${host.commit.slice(0, 12)} differs from pin ${pin.commit.slice(0, 12)}`, "npm run plugin:setup -- --pinned");
  const stale = isPrepared(host);
  add(stale.length ? "error" : "ok", "host prepared", stale.join(", "), stale.length ? "npm run plugin:setup" : "");
  const hostPkg = readJson(path.join(host.dir, "package.json"));
  const engines = hostPkg.engines?.node;
  if (engines) add(satisfies(process.versions.node, engines) ? "ok" : "error", "node vs host engines", `${process.versions.node} vs ${engines}`);

  const chrome = await findChrome(host.dir);
  add(chrome ? "ok" : "error", "chrome", chrome ?? "none found", chrome ? "" : "set CHROME_PATH or install Chromium");
  const ab = path.join(host.dir, "node_modules", ".bin", "agent-browser");
  add(fs.existsSync(ab) ? "ok" : "warn", "agent-browser (optional)", fs.existsSync(ab) ? ab : "not installed in host");

  // SDK compatibility
  const buildTypes = path.join(host.dir, "scripts", "build-plugin-types.mjs");
  if (!fs.existsSync(buildTypes)) add("warn", "sdk", "host has no build-plugin-types.mjs");
  else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sdk-"));
    const gen = run(process.execPath, [buildTypes, tmp], { cwd: host.dir, quiet: true });
    if (!gen.ok) add("warn", "sdk", `generation failed: ${gen.err.split("\n").pop()}`);
    else {
      const diff = summarizeSdkDiff(hashTree(tmp), hashTree(path.join(repoRoot, "shared", "sdk")));
      const files = [...diff.added.map((f) => `+${f}`), ...diff.removed.map((f) => `-${f}`), ...diff.changed.map((f) => `~${f}`)];
      add(diff.inSync ? "ok" : "warn", "sdk", diff.inSync ? "shared/sdk in sync with host" : `${files.length} file(s) differ: ${files.slice(0, 8).join(", ")}${files.length > 8 ? ", ..." : ""}`, diff.inSync ? "" : `npm run sdk:sync -- --from-learnharness ${host.dir}`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Plugin manifests vs host
  const pluginsSrc = path.join(host.dir, "src", "core", "plugins.ts");
  const hostApi = fs.existsSync(pluginsSrc) ? /PLUGIN_API_VERSION\s*=\s*(\d+)/.exec(fs.readFileSync(pluginsSrc, "utf8"))?.[1] : null;
  for (const ws of readJson(path.join(repoRoot, "package.json")).workspaces ?? []) {
    const manifestFile = path.join(repoRoot, ws, "manifest.json");
    if (!fs.existsSync(manifestFile)) continue;
    const m = readJson(manifestFile);
    if (m.minAppVersion && compareVersions(m.minAppVersion, hostPkg.version) > 0) {
      add("error", `${ws}: minAppVersion`, `requires ${m.minAppVersion}, host is ${hostPkg.version}`);
    } else add("ok", `${ws}: minAppVersion`, `${m.minAppVersion ?? "-"} <= host ${hostPkg.version}`);
    if (hostApi) add(String(m.apiVersion) === hostApi ? "ok" : "error", `${ws}: apiVersion`, `plugin ${m.apiVersion}, host ${hostApi}`);
  }
}

// Native addons per workspace plugin
for (const ws of readJson(path.join(repoRoot, "package.json")).workspaces ?? []) {
  const dist = path.join(repoRoot, ws, "dist");
  const native = listNative(dist);
  if (!native.length) continue;
  const here = `${process.platform}-${process.arch}`;
  const foreign = native.filter((f) => /(linux|darwin|win32)-(x64|arm64|ia32)/.test(f) && !f.includes(here));
  add("warn", `${ws}: native addons`, `${native.length} .node file(s) in dist (this machine: ${here}, ABI ${process.versions.modules}); binaries must be built on this OS/ABI${foreign.length ? `; foreign-platform files: ${foreign.join(", ")}` : ""}`, `npm run build -w ${ws}`);
}

const failed = checks.some((c) => c.level === "error");
if (json) console.log(JSON.stringify({ ok: !failed, checks }, null, 2));
else {
  const mark = { ok: "ok   ", warn: "warn ", error: "FAIL " };
  for (const c of checks) console.log(`${mark[c.level]} ${c.name}${c.detail ? `: ${c.detail}` : ""}${c.hint ? `\n       -> ${c.hint}` : ""}`);
  console.log(failed ? "\ndoctor: FAILED" : "\ndoctor: all required checks passed");
}
process.exit(failed ? 1 : 0);
