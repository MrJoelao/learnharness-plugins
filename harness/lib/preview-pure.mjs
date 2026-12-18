/** Pure helpers for plugin preview/test: no I/O, unit-tested in harness/test. */

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** Fallback for the host's AMBIENT_SECRET_ENV (used before a host is prepared). */
export const SECRET_ENV = /(API_KEY|ACCESS_KEY|SECRET|_TOKEN|_AUTH|CREDENTIALS)/i;
const SURFACE_KINDS = ["mode", "view", "settings", "route"];
const KIND_FIELD = { mode: "modeId", view: "viewId", route: "path" };

export const EXIT = { OK: 0, FAIL: 1, USAGE: 2, HOST_BUNDLE: 3, HOST_ACTIVATION: 4, HOST_TIMEOUT: 5, BUILD: 6, VALIDATE: 7 };

const EXIT_TEXT = {
  1: "host boot failure",
  2: "host usage error",
  3: "invalid plugin bundle or install (rejected by the host before boot)",
  4: "plugin activation error, or unknown --open mode",
  5: "plugins did not become active before the readiness timeout",
  6: "plugin build failed",
  7: "plugin validation failed",
};
export const describeExit = (code) => EXIT_TEXT[code] ?? `exit code ${code}`;

// ---- harness.json ----------------------------------------------------------

function checkKeys(obj, allowed, where, errors) {
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) errors.push(`${where}: unknown key "${key}"`);
}

const isSafeRelative = (p) => typeof p === "string" && p.startsWith("./") && !p.split("/").includes("..") && !p.includes("\\");

function parseSurface(raw, i, errors) {
  const where = `surfaces[${i}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void errors.push(`${where}: must be an object`);
  if (typeof raw.id !== "string" || !SLUG.test(raw.id)) errors.push(`${where}.id: must match ${SLUG}`);
  if (!SURFACE_KINDS.includes(raw.kind)) return void errors.push(`${where}.kind: must be one of ${SURFACE_KINDS.join(", ")}`);
  const field = KIND_FIELD[raw.kind];
  checkKeys(raw, ["id", "kind", "ready", ...(field ? [field] : [])], where, errors);
  if (field && (typeof raw[field] !== "string" || !raw[field])) errors.push(`${where}.${field}: required non-empty string for kind "${raw.kind}"`);
  if (raw.kind === "route" && typeof raw.path === "string" && !/^\/(?!\/)[^\s:]*$/.test(raw.path)) {
    errors.push(`${where}.path: must be an absolute path on the instance ("/..."), no scheme or host`);
  }
  if (raw.ready !== undefined && (typeof raw.ready !== "string" || !raw.ready)) errors.push(`${where}.ready: must be a CSS selector string`);
  return { id: raw.id, kind: raw.kind, ...(field && { [field]: raw[field] }), ...(raw.ready && { ready: raw.ready }) };
}

function parseScenario(raw, i, errors, secretEnv) {
  const where = `scenarios[${i}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void errors.push(`${where}: must be an object`);
  checkKeys(raw, ["id", "description", "surface", "module", "env"], where, errors);
  if (typeof raw.id !== "string" || !SLUG.test(raw.id)) errors.push(`${where}.id: must match ${SLUG}`);
  if (raw.description !== undefined && typeof raw.description !== "string") errors.push(`${where}.description: must be a string`);
  if (raw.surface !== undefined && typeof raw.surface !== "string") errors.push(`${where}.surface: must be a surface id`);
  if (!isSafeRelative(raw.module) || !/\.[cm]?js$/.test(raw.module)) errors.push(`${where}.module: must be a "./relative/file.mjs" path inside dev/`);
  const env = {};
  if (raw.env !== undefined) {
    if (!raw.env || typeof raw.env !== "object" || Array.isArray(raw.env)) errors.push(`${where}.env: must be an object of strings`);
    else {
      for (const [name, value] of Object.entries(raw.env)) {
        if (!ENV_NAME.test(name)) errors.push(`${where}.env.${name}: invalid variable name`);
        else if (secretEnv.test(name)) errors.push(`${where}.env.${name}: secret-looking names are dropped by the host's isolated env; pick another name`);
        else if (typeof value !== "string") errors.push(`${where}.env.${name}: must be a string`);
        else env[name] = value;
      }
    }
  }
  return { id: raw.id, description: raw.description ?? "", surface: raw.surface, module: raw.module, env };
}

function parseTest(raw, i, errors) {
  const where = `tests[${i}]`;
  const entry = typeof raw === "string" ? { path: raw } : raw;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return void errors.push(`${where}: must be a glob string or {path, requires}`);
  checkKeys(entry, ["path", "requires"], where, errors);
  if (!isSafeRelative(entry.path)) errors.push(`${where}.path: must be a "./relative/glob" inside dev/`);
  const requires = entry.requires ?? [];
  if (!Array.isArray(requires) || requires.some((r) => r !== "network")) errors.push(`${where}.requires: only ["network"] is supported`);
  return { path: entry.path, requires };
}

/** Validate and normalise dev/harness.json. Throws one Error listing every problem. `secretEnv`: the host's AMBIENT_SECRET_ENV when known. */
export function parseHarnessJson(value, { secretEnv = SECRET_ENV } = {}) {
  const errors = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("harness.json: must be an object");
  checkKeys(value, ["$schema", "surfaces", "defaultSurface", "scenarios", "tests"], "harness.json", errors);
  const list = (key) => {
    if (value[key] === undefined) return [];
    if (!Array.isArray(value[key])) return void errors.push(`${key}: must be an array`) ?? [];
    return value[key];
  };
  const surfaces = list("surfaces").map((s, i) => parseSurface(s, i, errors)).filter(Boolean);
  const scenarios = list("scenarios").map((s, i) => parseScenario(s, i, errors, secretEnv)).filter(Boolean);
  const tests = list("tests").map((t, i) => parseTest(t, i, errors)).filter(Boolean);
  for (const [name, items] of [["surfaces", surfaces], ["scenarios", scenarios]]) {
    const seen = new Set();
    for (const { id } of items) {
      if (seen.has(id)) errors.push(`${name}: duplicate id "${id}"`);
      seen.add(id);
    }
  }
  const ids = new Set(surfaces.map((s) => s.id));
  if (value.defaultSurface !== undefined && !ids.has(value.defaultSurface)) errors.push(`defaultSurface: "${value.defaultSurface}" is not a declared surface`);
  for (const sc of scenarios) if (sc.surface !== undefined && !ids.has(sc.surface)) errors.push(`scenario "${sc.id}": surface "${sc.surface}" is not declared`);
  if (errors.length) throw new Error(`Invalid harness.json:\n  - ${errors.join("\n  - ")}`);
  return { surfaces, defaultSurface: value.defaultSurface ?? surfaces[0]?.id, scenarios, tests };
}

export const EMPTY_HARNESS = { surfaces: [], defaultSurface: undefined, scenarios: [], tests: [] };

// ---- plugin selection ------------------------------------------------------

const within = (dir, cwd) => cwd === dir || cwd.startsWith(`${dir}/`);

/**
 * Pick the target plugin. plugins: [{id, dir}] (workspace plugins, absolute dirs).
 * Order: explicit id, LH_PLUGIN, plugin directory containing cwd, the only plugin.
 */
export function selectPlugin({ id, env = {}, cwd, plugins }) {
  const wanted = id ?? env.LH_PLUGIN;
  if (wanted) {
    const hit = plugins.find((p) => p.id === wanted);
    return hit ? { kind: "found", plugin: hit } : { kind: "unknown", id: wanted };
  }
  const here = plugins.find((p) => within(p.dir, cwd));
  if (here) return { kind: "found", plugin: here };
  if (plugins.length === 1) return { kind: "found", plugin: plugins[0] };
  return { kind: "ambiguous" };
}

// ---- surfaces --------------------------------------------------------------

const enc = encodeURIComponent;

/** Mode ids the host must open (--open) for this run. */
export function modesToOpen({ harness, surfaceId, scenario }) {
  const selected = surfaceId ?? scenario?.surface;
  const modes = harness.surfaces.filter((s) => s.kind === "mode" && (!selected || s.id === selected)).map((s) => s.modeId);
  return [...new Set(modes)];
}

/** Registered modes that need a workspace created through the API (no declared surface opened them). */
export function missingWorkspaceModes({ launchPlugin, harness, selected }) {
  if (selected) return [];
  const have = new Set(launchPlugin.workspaces.map((w) => w.modeId));
  const declared = new Set(harness.surfaces.filter((s) => s.kind === "mode").map((s) => s.modeId));
  return launchPlugin.modes.map((m) => m.modeId).filter((m) => !have.has(m) && !declared.has(m));
}

/**
 * Resolve concrete surfaces: declared ones first, then discovered modes, then settings.
 * With `selected`, only that surface's workspace was opened, so other mode surfaces are skipped.
 * Settings is a dialog opened by the host's own event, so its url is the app home.
 */
export function deriveSurfaces({ baseUrl, pluginId, launchPlugin, harness, selected }) {
  const out = [];
  const workspaceFor = (modeId) => launchPlugin.workspaces.find((w) => w.modeId === modeId);
  for (const s of harness.surfaces) {
    if (s.kind === "mode") {
      const ws = workspaceFor(s.modeId);
      if (!ws && selected && selected !== s.id) continue;
      if (!ws) throw new Error(`Surface "${s.id}": no workspace exists for mode "${s.modeId}" (is the mode registered?)`);
      out.push({ ...s, url: ws.url, workspaceId: ws.id });
    } else if (s.kind === "view") out.push({ ...s, url: `${baseUrl}/plugins/${enc(pluginId)}/${enc(s.viewId)}` });
    else if (s.kind === "route") out.push({ ...s, url: `${baseUrl}${s.path}` });
    else out.push({ ...s, url: `${baseUrl}/chat/new` });
  }
  const declaredModes = new Set(harness.surfaces.filter((s) => s.kind === "mode").map((s) => s.modeId));
  for (const ws of launchPlugin.workspaces) {
    if (!declaredModes.has(ws.modeId)) out.push({ id: `mode-${ws.modeId}`, kind: "mode", modeId: ws.modeId, url: ws.url, workspaceId: ws.id });
  }
  if (!out.some((s) => s.kind === "settings")) out.push({ id: "settings", kind: "settings", url: `${baseUrl}/chat/new` });
  return out;
}

/** Surfaces a run covers: one when selected (or the scenario's), else all. */
export function pickSurfaces({ surfaces, surfaceId, scenario }) {
  const wanted = surfaceId ?? scenario?.surface;
  if (!wanted) return surfaces;
  const hit = surfaces.filter((s) => s.id === wanted);
  if (!hit.length) throw new Error(`Unknown surface "${wanted}". Available: ${surfaces.map((s) => s.id).join(", ")}`);
  return hit;
}

// ---- evidence --------------------------------------------------------------

/** Strip query/hash, tokens, and machine-specific paths before anything lands in a report. */
export function sanitize(text, { scratch, hostDir, pluginDir, home } = {}) {
  let out = String(text ?? "");
  for (const [dir, label] of [[scratch, "<scratch>"], [pluginDir, "<plugin>"], [hostDir, "<host>"], [home, "~"]]) {
    if (dir) out = out.split(dir).join(label);
  }
  return out
    .replace(/(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/g, "$1")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "<redacted>")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "<redacted>");
}

/** Files that must never ship inside dist. */
export function findDistLeaks(relativePaths) {
  return relativePaths.map((p) => p.replaceAll("\\", "/")).filter((p) => p === "dev" || p.startsWith("dev/") || p.split("/").at(-1) === "harness.json" || /\.(test|spec)\.[^/]+$/.test(p));
}

export const loopbackUrl = (value) => {
  try {
    const { hostname, protocol } = new URL(value);
    return protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
};

/** Agent Browser commands the wrapper allows (no auth, connect, network, storage, upload, record, batch, plugin, tab). */
const BROWSER_COMMANDS = new Set([
  "open", "goto", "navigate", "back", "forward", "reload", "snapshot", "click", "dblclick", "type", "fill", "press", "keyboard", "hover",
  "focus", "check", "uncheck", "select", "scroll", "scrollintoview", "wait", "screenshot", "get", "is", "find", "eval", "console", "errors", "close",
]);
const NAVIGATING_COMMANDS = new Set(["open", "goto", "navigate"]);
const BROWSER_FLAGS = new Set(["--json", "-i", "--interactive", "-c", "--compact", "-d", "--depth", "-s", "--selector", "--annotate", "--by"]);
const FLAGS_WITH_VALUE = new Set(["-d", "--depth", "-s", "--selector", "--by"]);

/**
 * Validate `plugin:browser` arguments against an allowlist of commands and flags. Returns
 * `{ok:true, urls}` (navigation targets for the caller's target guard) or `{ok:false, reason}`.
 * Only navigation commands are guarded; in-page navigation after load (clicks, eval) is not intercepted.
 */
export function checkBrowserArgs(args) {
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith("-") || /^-\d+$/.test(arg)) positionals.push(arg);
    else if (BROWSER_FLAGS.has(arg)) i += FLAGS_WITH_VALUE.has(arg) ? 1 : 0;
    else return { ok: false, reason: `flag ${arg.split("=")[0]} is not allowed: the harness owns the browser's config, session, engine, launch args, providers and state` };
  }
  const [cmd] = positionals;
  if (!cmd) return { ok: false, reason: "no agent-browser command given" };
  if (!BROWSER_COMMANDS.has(cmd)) return { ok: false, reason: `command "${cmd}" is not allowed. Allowed: ${[...BROWSER_COMMANDS].join(", ")}` };
  return { ok: true, urls: NAVIGATING_COMMANDS.has(cmd) ? positionals.slice(1, 2) : [] };
}
