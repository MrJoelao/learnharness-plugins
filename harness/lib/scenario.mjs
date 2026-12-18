/** Scenario loading and the context handed to scenario hooks and plugin tests. */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { devPath } from "./plugin.mjs";
import { deriveSurfaces, loopbackUrl, missingWorkspaceModes, pickSurfaces } from "./preview-pure.mjs";

/** fetch against the instance's real HTTP API; loopback only, /api/* only. */
export function createApi(baseUrl) {
  if (!loopbackUrl(baseUrl)) throw new Error(`Refusing non-loopback base URL: ${baseUrl}`);
  const call = async (method, apiPath, body) => {
    if (!/^\/api\/[^\s]*$/.test(apiPath)) throw new Error(`api paths must start with /api/: ${apiPath}`);
    const res = await fetch(`${baseUrl}${apiPath}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let parsed = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
    if (!res.ok) throw Object.assign(new Error(`${method} ${apiPath} -> ${res.status}: ${text.slice(0, 300)}`), { status: res.status, body: parsed });
    return parsed;
  };
  return { get: (p) => call("GET", p), post: (p, b) => call("POST", p, b ?? {}), put: (p, b) => call("PUT", p, b ?? {}), del: (p) => call("DELETE", p) };
}

export function withPluginApi(api, pluginId) {
  return {
    ...api,
    createWorkspace: async (modeId, title) => (await api.post("/api/workspaces", { pluginId, modeId, ...(title && { title }) })).workspace,
    callPlugin: async (operation, input) => (await api.post(`/api/plugins/${encodeURIComponent(pluginId)}/call`, { operation, input })).result,
  };
}

/** Find a declared scenario and import its module; hooks stay optional. */
export async function loadScenario(harness, scenarioId) {
  if (!scenarioId) return null;
  const def = harness.scenarios.find((s) => s.id === scenarioId);
  if (!def) throw new Error(`Unknown scenario "${scenarioId}". Declared: ${harness.scenarios.map((s) => s.id).join(", ") || "none"}`);
  const mod = await import(pathToFileURL(devPath(harness, def.module)).href);
  return { def, mod };
}

/**
 * After the launcher reports ready: create workspaces for discovered modes, derive surfaces,
 * build the scenario context. `restart` is supplied by the caller (not every run mode supports it).
 */
export async function prepareSession({ plugin, harness, launch, scenario, surfaceId, restart, log }) {
  const launchPlugin = launch.plugins.find((p) => p.id === plugin.id);
  if (!launchPlugin) throw new Error(`Launcher did not report plugin "${plugin.id}"`);
  const api = withPluginApi(createApi(launch.url), plugin.id);
  const selected = surfaceId ?? scenario?.def.surface;
  for (const modeId of missingWorkspaceModes({ launchPlugin, harness, selected })) {
    const ws = await api.createWorkspace(modeId, `${modeId} (harness)`);
    launchPlugin.workspaces.push({ modeId, id: ws.id, url: `${launch.url}/workspaces/${ws.id}` });
  }
  const all = deriveSurfaces({ baseUrl: launch.url, pluginId: plugin.id, launchPlugin, harness, selected });
  const surfaces = pickSurfaces({ surfaces: all, surfaceId, scenario: scenario?.def });
  const dataDir = path.join(launch.scratch, "scenario-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const ctx = {
    baseUrl: launch.url,
    plugin: { id: plugin.id, dir: plugin.dir },
    scratch: launch.scratch,
    dataDir,
    surfaces: all,
    api,
    restart,
    log,
  };
  return { ctx, surfaces, all, launchPlugin };
}

export async function runHook(scenario, name, ctx) {
  const hook = scenario?.mod[name];
  if (typeof hook === "function") await hook(ctx);
}
