import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { isNodePtyRuntimeFile } from "./node-pty-files.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
const require = createRequire(import.meta.url);

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = { absWorkingDir: root, bundle: true, target: "es2022", minify: true, legalComments: "eof" };
await build({ ...common, entryPoints: ["src/main.ts"], outfile: path.join(output, "main.js"), format: "esm", platform: "browser" });
await build({ ...common, entryPoints: ["src/backend.ts"], outfile: path.join(output, "backend.cjs"), format: "cjs", platform: "node", plugins: [{
  name: "vendored-node-pty",
  setup(builder) {
    builder.onResolve({ filter: /^node-pty$/ }, () => ({ path: "./vendor/node-pty", external: true }));
  },
}] });

// node-pty needs a platform/Node-ABI native addon at runtime. Keep it external
// and copy its runtime JS plus the installed native binary into the plugin bundle.
// LearnHarness rejects any node_modules directory inside dist/, hence vendor/.
const ptyPackageRoot = path.dirname(require.resolve("node-pty/package.json", { paths: [root] }));
const ptyOutput = path.join(output, "vendor", "node-pty");
fs.mkdirSync(ptyOutput, { recursive: true });
fs.copyFileSync(path.join(ptyPackageRoot, "package.json"), path.join(ptyOutput, "package.json"));
fs.copyFileSync(path.join(ptyPackageRoot, "LICENSE"), path.join(ptyOutput, "LICENSE"));
fs.cpSync(path.join(ptyPackageRoot, "lib"), path.join(ptyOutput, "lib"), {
  recursive: true,
  filter: (item) => !item.endsWith(".map") && !item.endsWith(".test.js"),
});
for (const directory of ["build/Release", "build/Debug", "prebuilds"]) {
  const source = path.join(ptyPackageRoot, directory);
  if (fs.existsSync(source)) {
    fs.cpSync(source, path.join(ptyOutput, directory), {
      recursive: true,
      filter: (item) => fs.statSync(item).isDirectory() || isNodePtyRuntimeFile(item),
    });
  }
}
// node-pty 1.1.0 publishes its macOS prebuilt spawn-helper without the executable
// bit, and node-pty then fails every spawn with "posix_spawnp failed".
for (const entry of fs.readdirSync(ptyOutput, { recursive: true })) {
  if (path.basename(entry) === "spawn-helper") fs.chmodSync(path.join(ptyOutput, entry), 0o755);
}
try {
  const requireFromBundle = createRequire(path.join(output, "backend.cjs"));
  if (typeof requireFromBundle("./vendor/node-pty").spawn !== "function") throw new Error("node-pty spawn API is missing");
  // On Windows, requiring node-pty loads no native addon: load it explicitly.
  requireFromBundle("./vendor/node-pty/lib/utils").loadNativeModule(process.platform === "win32" ? "conpty" : "pty");
} catch (error) {
  throw new Error(`node-pty cannot load for ${process.platform}-${process.arch} in this Node runtime; rebuild it before packaging.`, { cause: error });
}

// Plugin runtime serves secondary assets from assets/ with MIME types keyed by extension.
// Ship the ES module worker with a .js extension so browsers accept its JavaScript MIME type.
const pdfWorker = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs", { paths: [root] });
const assetsOutput = path.join(output, "assets");
fs.mkdirSync(assetsOutput, { recursive: true });
fs.copyFileSync(pdfWorker, path.join(assetsOutput, "pdf.worker.min.js"));

// Bundle styles.css with esbuild so @import "../../shared/plugin-base.css" is inlined
if (fs.existsSync(path.join(root, "src/styles.css"))) {
  await build({
    entryPoints: [path.join(root, "src/styles.css")],
    outfile: path.join(output, "styles.css"),
    bundle: true,
    minify: true
  });
}

for (const file of ["manifest.json", "README.md"]) {
  if (fs.existsSync(path.join(root, file))) {
    fs.copyFileSync(path.join(root, file), path.join(output, file));
  }
}

const licenseSrc = [path.join(root, "LICENSE"), path.join(root, "..", "LICENSE")].find((candidate) => fs.existsSync(candidate));
if (licenseSrc) {
  fs.copyFileSync(licenseSrc, path.join(output, "LICENSE"));
}

const presetsSrc = path.join(root, "presets");
if (fs.existsSync(presetsSrc)) {
  fs.cpSync(presetsSrc, path.join(output, "presets"), { recursive: true });
}

console.log(`Built ${root}: ${output}`);
