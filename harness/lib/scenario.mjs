/** Scenario loading and the context handed to scenario hooks and plugin tests. */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { devPath, loadHarness, pluginAtPath } from "./plugin.mjs";
import { hookTimeoutMs, withTimeout } from "./lifecycle-pure.mjs";
import { loopbackUrl } from "./preview-pure.mjs";
import { defaultSurfaceOf, discoverSurfaces, modesNeedingWorkspace, resolveUrls, selectSurfaces } from "./surfaces.mjs";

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
 * After the launcher reports ready: discover every surface, select the run's, create the workspaces the selected
 * modes need, resolve urls, build the scenario context. `restart` is supplied by the caller.
 * `all` keeps every discovered surface (unselected ones without urls); `surfaces` is what the run covers.
 */
export async function prepareSession({ plugin, harness, bundle, launch, scenario, surfaceId, restart, log }) {
  const launchPlugin = launch.plugins.find((p) => p.id === plugin.id);
  if (!launchPlugin) throw new Error(`Launcher did not report plugin "${plugin.id}"`);
  const api = withPluginApi(createApi(launch.url), plugin.id);
  const discovered = discoverSurfaces({ modes: launchPlugin.modes, scan: bundle.scan, harness });
  const defaultSurface = defaultSurfaceOf({ surfaces: discovered, wanted: harness.defaultSurface });
  const selected = selectSurfaces({ surfaces: discovered, wanted: surfaceId ?? scenario?.def.surface });
  for (const modeId of modesNeedingWorkspace({ selected, workspaces: launchPlugin.workspaces })) {
    const ws = await api.createWorkspace(modeId, `${modeId} (harness)`);
    launchPlugin.workspaces.push({ modeId, id: ws.id, url: `${launch.url}/workspaces/${ws.id}` });
  }
  const resolved = resolveUrls({ surfaces: selected, baseUrl: launch.url, pluginId: plugin.id, workspaces: launchPlugin.workspaces });
  const all = discovered.map((s) => resolved.find((r) => r.id === s.id) ?? s);
  const dataDir = path.join(launch.scratch, "scenario-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const ctx = { baseUrl: launch.url, plugin: { id: plugin.id, dir: plugin.dir }, scratch: launch.scratch, dataDir, surfaces: all, api, restart, log };
  return { ctx, surfaces: resolved, all, defaultSurface };
}

/** Run an optional hook; a hook that hangs is abandoned after LH_HARNESS_HOOK_TIMEOUT_MS (default 120s). */
export async function runHook(scenario, name, ctx) {
  const hook = scenario?.mod[name];
  if (typeof hook === "function") await withTimeout(Promise.resolve().then(() => hook(ctx)), hookTimeoutMs(), `scenario ${name}`);
}

/** Teardown that never throws: the failure is returned (null = fine) so cleanup can continue and report it. */
export async function runTeardown(scenario, ctx, log) {
  if (!scenario) return null;
  try {
    await runHook(scenario, "teardown", ctx);
    return null;
  } catch (error) {
    log(`teardown failed: ${error.message}`);
    return error;
  }
}

/** Context for the teardown of an instance started by another process (`plugin:stop`), rebuilt from its session record. */
export async function runStoredTeardown(session, log) {
  if (!session?.scenario || !session.pluginDir) return null;
  try {
    const plugin = pluginAtPath(session.pluginDir);
    const scenario = await loadScenario(loadHarness(plugin), session.scenario);
    const ctx = {
      baseUrl: session.url, plugin: { id: plugin.id, dir: plugin.dir }, scratch: session.scratch, dataDir: path.join(session.scratch, "scenario-data"),
      surfaces: session.surfaces ?? [], api: withPluginApi(createApi(session.url), plugin.id), log,
      restart: async () => { throw new Error("ctx.restart() is not available during plugin:stop"); },
    };
    return await runTeardown(scenario, ctx, log);
  } catch (error) {
    log(`teardown failed: ${error.message}`);
    return error;
  }
}
