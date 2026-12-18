/**
 * Testkit for plugin tests run by `npm run test:ui` (node --test, files listed in dev/harness.json).
 * Import it through the LH_TESTKIT env var the runner sets, so the path is the same for every plugin:
 *
 *   const { connect } = await import(process.env.LH_TESTKIT);
 *   const kit = await connect();
 *   ...
 *   await kit.close();
 *
 * connect() -> { preview, browser, page, surfaceUrl(id), open(id), api, theme(mode), captureEvidence(name),
 *                restart(), close() }
 */
import fs from "node:fs";
import { launchBrowser, openSurface, screenshot, setTheme } from "./lib/browser.mjs";
import { restartInstance } from "./lib/launcher.mjs";
import { createApi, withPluginApi } from "./lib/scenario.mjs";

export async function connect() {
  const file = process.env.LH_PREVIEW_JSON;
  if (!file) throw new Error("LH_PREVIEW_JSON is not set: run this test through `npm run test:ui`");
  const preview = JSON.parse(fs.readFileSync(file, "utf8"));
  const api = withPluginApi(createApi(preview.url), preview.plugin.id);
  const browser = await launchBrowser(preview.hostDir);
  const page = await browser.newPage();
  const surface = (id) => {
    const hit = preview.surfaces.find((s) => s.id === id);
    if (!hit) throw new Error(`Unknown surface "${id}". Available: ${preview.surfaces.map((s) => s.id).join(", ")}`);
    return hit;
  };
  return {
    preview,
    browser,
    page,
    api,
    surfaceUrl: (id) => surface(id).url,
    /** Navigate the shared page to a surface and wait until it is ready. */
    open: (id) => openSurface(page, surface(id), preview.plugin.id),
    theme: (mode) => setTheme(api, mode),
    /** Screenshot into the run's evidence dir; returns the file path. */
    captureEvidence: (name) => screenshot(page, preview.evidenceDir, `test-${name.replace(/[^\w-]+/g, "-")}`),
    /** Host restart on the same scratch: storage persists, the page must be reloaded afterwards. */
    restart: async () => {
      await restartInstance({ dir: preview.hostDir }, preview.scratch, preview.plugin.dir); // scenario env comes from the scratch's session file
    },
    close: () => browser.close(),
  };
}
