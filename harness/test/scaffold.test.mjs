import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkBrowserArgs, parseHarnessJson } from "../lib/preview-pure.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const rootPackage = () => fs.readFileSync(path.join(repoRoot, "package.json"), "utf8");

function scaffold(template, id) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "lh-scaffold-"));
  const r = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "create-plugin.mjs"), id, "--template=" + template, "--dir", parent], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return { parent, dir: path.join(parent, id) };
}

for (const template of ["lab", "library", "tool"]) {
  test(`scaffold ${template}: harness-ready output, root workspaces untouched with --dir`, () => {
    const before = rootPackage();
    const { parent, dir } = scaffold(template, "demo-plug");
    try {
      assert.equal(rootPackage(), before);
      assert.ok(fs.existsSync(path.join(dir, "manifest.json")));
      const css = fs.readFileSync(path.join(dir, "src", "styles.css"), "utf8");
      const importPath = /@import "([^"]+)"/.exec(css)[1];
      assert.ok(fs.existsSync(path.resolve(dir, "src", importPath)), `base css import does not resolve: ${importPath}`);
      const harnessFile = path.join(dir, "dev", "harness.json");
      if (template === "lab") {
        assert.ok(!fs.existsSync(harnessFile), "lab is discovered, it needs no dev/harness.json");
      } else {
        const harness = parseHarnessJson(JSON.parse(fs.readFileSync(harnessFile, "utf8")));
        assert.equal(harness.surfaces[0].kind, "view");
        const main = fs.readFileSync(path.join(dir, "src", "main.ts"), "utf8");
        assert.ok(main.includes(`id: "${harness.surfaces[0].viewId}"`), "viewId must match the registered view");
        assert.ok(harness.surfaces[0].ready.startsWith(".demo-plug-root"));
        assert.ok(!fs.readFileSync(path.join(dir, "scripts", "build.mjs"), "utf8").includes("dev"), "build must not copy dev/");
      }
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
}

test("plugin:browser argument check blocks real-browser attach, profiles and non-URL navigation", () => {
  assert.equal(checkBrowserArgs([]).ok, false);
  for (const bad of [["--auto-connect", "snapshot"], ["--cdp", "9222", "snapshot"], ["--profile=x", "open", "http://localhost:3105"], ["connect", "9222"], ["--session", "x", "snapshot"]]) {
    assert.equal(checkBrowserArgs(bad).ok, false, bad.join(" "));
  }
  assert.deepEqual(checkBrowserArgs(["open", "http://localhost:3105/x"]), { ok: true, urls: ["http://localhost:3105/x"] });
  assert.deepEqual(checkBrowserArgs(["open", "example.com"]).urls, ["example.com"]);
  assert.deepEqual(checkBrowserArgs(["snapshot"]).urls, []);
  assert.deepEqual(checkBrowserArgs(["--json", "screenshot", "artifacts/a.png"]).urls, []);
});
