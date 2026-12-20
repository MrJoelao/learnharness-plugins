/**
 * Pure surface logic: discovery, selection, classification. No I/O, unit-tested in harness/test/surfaces.test.mjs.
 *
 * A surface is anything a plugin contributes to the UI. What the runtime lets us find, and how:
 *   mode      runtime  GET /api/plugins/modes (backend registerMode); opened as a workspace
 *   view      static   registerView({id}) in the built frontend bundle; opened at /plugins/<id>/<viewId>
 *   settings  static   registerSettings(...); opened through the host's lh:open-plugin-settings event
 *   route     declared dev/harness.json only (any absolute path on the instance)
 * Contributions that exist only inside a host context (an action in the sidebar, a side panel, a selection toolbar,
 * a renderer inside chat output, a dialog opened from a click) are detected statically but cannot be opened by id:
 * they are reported `undetectable` unless a declared surface/scenario/test covers them.
 */

export const OPENABLE_KINDS = ["mode", "view", "settings", "route"];

/** Frontend registration -> surface kind, and why it cannot be opened by id. */
const CONTEXT_ONLY = {
  registerAction: ["action", "needs a host placement (sidebar, graph, top bar, keyboard) to run"],
  registerSidePanel: ["side-panel", "opens inside a host page; drive it from a scenario or plugin test"],
  registerTopBarItem: ["top-bar-item", "mounts in the host top bar of a session or own view"],
  registerSelectionAction: ["selection-action", "appears only on a text selection in a host page"],
  registerCodeBlock: ["code-block", "renders only inside chat output that contains such a block"],
  registerToolRenderer: ["tool-renderer", "renders only for a tool call in a chat session"],
  registerQuestionRenderer: ["question-renderer", "renders only for a question in a session"],
  registerProblemRenderer: ["problem-renderer", "renders only for a problem in a session"],
  registerSubmissionInterceptor: ["submission-interceptor", "runs on a submission, has no UI of its own"],
};
const OVERLAYS = {
  openDialog: ["dialog", "opened by an interaction"],
  openSurface: ["overlay", "opened by an interaction"],
  openSidePanel: ["side-panel-open", "opened by an interaction"],
  openPopover: ["popover", "opened by an interaction"],
  openMenu: ["menu", "opened by an interaction"],
};

const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
const LITERAL_ID = String.raw`\{[^{}]{0,400}?\bid\s*:\s*(["'\x60])([^"'\x60]+)\1`;
/** `.name(`, `?.name(`, `["name"](` and a template-literal key: every spelling of a literal member call. */
const memberCall = (method) => String.raw`(?:\??\.|\[\s*["'\x60])${method}(?:["'\x60]\s*\])?\s*(?:\?\.)?\(`;
const wordCount = (source, word) => (source.match(new RegExp(String.raw`\b${word}\b`, "g")) ?? []).length;
const COMPUTED_REGISTER = /\[\s*["'\x60]register["'\x60]\s*\+|\bregister\$\{/;

/**
 * Scan a built frontend bundle for UI registrations. Method names survive minification, ids are read when they
 * are string literals. Returns [{ kind, id|null, reason? }]; id null means the registration exists with a dynamic id.
 * A registration method that appears more often than the calls the scan parsed (alias, destructuring, computed name)
 * yields one { kind: "unparsed" } entry: the plugin has UI the scan cannot see, which is never the same as no UI.
 */
export function scanFrontendSource(source) {
  const found = [];
  const add = (entry) => {
    if (!found.some((f) => f.kind === entry.kind && f.id === entry.id && entry.id !== null)) found.push(entry);
  };
  const unparsed = [];
  const account = (method, parsed) => { if (wordCount(source, method) > parsed) unparsed.push(method); };
  let parsedViews = 0;
  for (const m of source.matchAll(new RegExp(String.raw`${memberCall("registerView")}\s*(?:${LITERAL_ID})?`, "g"))) { parsedViews += 1; add({ kind: "view", id: m[2] ?? null }); }
  account("registerView", parsedViews);
  const settingsCalls = source.match(new RegExp(memberCall("registerSettings"), "g"))?.length ?? 0;
  if (settingsCalls) found.push({ kind: "settings", id: null });
  account("registerSettings", settingsCalls);
  for (const [method, [kind, reason]] of Object.entries(CONTEXT_ONLY)) {
    let parsed = 0;
    for (const m of source.matchAll(new RegExp(String.raw`${memberCall(method)}\s*(?:${LITERAL_ID})?`, "g"))) { parsed += 1; add({ kind, id: m[2] ?? null, reason }); }
    account(method, parsed);
  }
  for (const [method, [kind, reason]] of Object.entries(OVERLAYS)) {
    if (new RegExp(memberCall(method)).test(source)) found.push({ kind, id: null, reason });
  }
  if (unparsed.length || COMPUTED_REGISTER.test(source)) {
    found.push({ kind: "unparsed", id: null, reason: `registration the static scan cannot parse (${unparsed.join(", ") || "computed method name"}: alias, destructuring or computed call); declare the surface in dev/harness.json` });
  }
  return found;
}

export class SurfaceError extends Error {}

const targetKey = (s) => `${s.kind}:${s.modeId ?? s.viewId ?? s.path ?? s.id}`;

/**
 * Every surface of one plugin, in stable order: declared (harness.json) first, then runtime modes, then
 * statically detected views/settings, then context-only contributions. A declared surface replaces the discovered
 * one with the same target. Two different targets mapping to one id is an ambiguity error listing both.
 * `modes`: [{modeId}] from the host API; `scan`: scanFrontendSource output (empty for a bundle without frontend).
 */
export function discoverSurfaces({ modes = [], scan = [], harness }) {
  const modeIds = new Set(modes.map((m) => m.modeId));
  const out = [];
  const byId = new Map();
  const push = (surface) => {
    const clash = byId.get(surface.id);
    if (clash) {
      if (targetKey(clash) === targetKey(surface)) return;
      throw new SurfaceError(`Ambiguous surface id "${surface.id}": ${describe(clash)} and ${describe(surface)}. Rename one in dev/harness.json.`);
    }
    byId.set(surface.id, surface);
    out.push(surface);
  };
  for (const s of harness.surfaces) {
    const surface = { ...s, source: "declared", openable: true };
    if (s.kind === "mode" && !modeIds.has(s.modeId)) surface.problem = `declared mode "${s.modeId}" is not registered by the plugin (registered: ${[...modeIds].join(", ") || "none"})`;
    push(surface);
  }
  const declaredTargets = new Set(out.map(targetKey));
  const discovered = [];
  for (const m of modes) discovered.push({ id: `mode-${slug(m.modeId)}`, kind: "mode", modeId: m.modeId, source: "runtime", openable: true });
  for (const f of scan) {
    if (f.kind === "view" && f.id) discovered.push({ id: `view-${slug(f.id)}`, kind: "view", viewId: f.id, source: "static", openable: true });
    else if (f.kind === "settings") discovered.push({ id: "settings", kind: "settings", source: "static", openable: true });
    else if (f.kind === "view") discovered.push({ id: "view-dynamic", kind: "view", source: "static", openable: false, reason: "registerView with a non-literal id; declare the view in dev/harness.json" });
    else discovered.push({ id: f.id ? `${f.kind}-${slug(f.id)}` : `ui-${f.kind}`, kind: f.kind, source: "static", openable: false, reason: f.reason });
  }
  for (const d of discovered) if (!declaredTargets.has(targetKey(d))) push(d);
  return out;
}

const describe = (s) => `${s.source} ${s.kind}${s.modeId ? ` "${s.modeId}"` : s.viewId ? ` "${s.viewId}"` : ""}`;

/**
 * Pick the surfaces a run covers. `wanted` (--surface, else the scenario's) matches an id exactly, else a unique
 * mode/view name; several matches or none is an error listing the candidates. Without it: every surface.
 */
export function selectSurfaces({ surfaces, wanted }) {
  if (!wanted) return surfaces;
  const exact = surfaces.filter((s) => s.id === wanted);
  const hits = exact.length ? exact : surfaces.filter((s) => s.modeId === wanted || s.viewId === wanted);
  if (hits.length === 1) return hits;
  const list = (items) => items.map((s) => `${s.id} (${s.kind})`).join(", ");
  if (!hits.length) throw new SurfaceError(`Unknown surface "${wanted}". Available: ${list(surfaces) || "none (the plugin has no UI surfaces)"}`);
  throw new SurfaceError(`Ambiguous surface "${wanted}": matches ${list(hits)}. Use the full id.`);
}

/** The surface `defaultSurface` names, else the first openable one. */
export function defaultSurfaceOf({ surfaces, wanted }) {
  if (wanted) {
    const hit = surfaces.find((s) => s.id === wanted);
    if (!hit) throw new SurfaceError(`defaultSurface "${wanted}" matches no surface. Available: ${surfaces.map((s) => s.id).join(", ") || "none"}`);
    return hit;
  }
  return surfaces.find((s) => s.openable && !s.problem);
}

/** Selected, openable surfaces that still need a workspace created through the API. */
export const modesNeedingWorkspace = ({ selected, workspaces }) => {
  const have = new Set(workspaces.map((w) => w.modeId));
  return [...new Set(selected.filter((s) => s.kind === "mode" && s.openable && !s.problem && !have.has(s.modeId)).map((s) => s.modeId))];
};

const enc = encodeURIComponent;

/** Concrete urls for openable surfaces. Settings is a dialog opened by the host's own event, so it lives on the app home. */
export function resolveUrls({ surfaces, baseUrl, pluginId, workspaces }) {
  return surfaces.map((s) => {
    if (!s.openable || s.problem) return s;
    if (s.kind === "mode") {
      const ws = workspaces.find((w) => w.modeId === s.modeId);
      return ws ? { ...s, url: ws.url, workspaceId: ws.id } : { ...s, problem: `no workspace exists for mode "${s.modeId}"` };
    }
    if (s.kind === "view") return { ...s, url: `${baseUrl}/plugins/${enc(pluginId)}/${enc(s.viewId)}` };
    if (s.kind === "route") return { ...s, url: `${baseUrl}${s.path}` };
    return { ...s, url: `${baseUrl}/chat/new` };
  });
}

// ---- classification --------------------------------------------------------

export const STATUS = { VERIFIED: "verified", FAILED: "failed", SKIPPED: "skipped", UNDETECTABLE: "undetectable" };

/**
 * One surface -> { status, reason }. `checks` are the run's check records ({id, surface, status, detail}).
 * Verified needs a passing `plugin-content` check: loading without errors proves only that the host works.
 */
export function classifySurface({ surface, selected, checks }) {
  if (surface.problem) return { status: STATUS.FAILED, reason: surface.problem };
  if (!surface.openable) return { status: STATUS.UNDETECTABLE, reason: surface.reason ?? "cannot be opened by id" };
  if (!selected) return { status: STATUS.SKIPPED, reason: "not selected by --surface or the scenario" };
  const mine = checks.filter((c) => c.surface === surface.id);
  const failed = mine.filter((c) => c.status === "FAIL");
  if (failed.length) return { status: STATUS.FAILED, reason: [...new Set(failed.map((c) => c.id))].join(", ") };
  const proof = mine.find((c) => c.id === "plugin-content");
  if (!mine.length) return { status: STATUS.SKIPPED, reason: "not reached: the run stopped before this surface" };
  if (!proof) return { status: STATUS.SKIPPED, reason: "not reached: the run stopped before this surface" };
  if (proof.status === "SKIPPED") return { status: STATUS.UNDETECTABLE, reason: proof.detail };
  return { status: STATUS.VERIFIED, reason: proof.detail || "plugin content rendered, no errors" };
}

/**
 * Overall verdict. Never green on host-only evidence:
 *   failed      any surface failed
 *   verified    every plugin surface verified
 *   partial     some verified, others skipped or undetectable (see `coverageOf` for which)
 *   no-ui       the plugin contributes no UI at all (clean pass)
 *   unverified  the plugin has UI but nothing could be verified (all skipped or undetectable)
 */
export function verdictOf(surfaces) {
  if (surfaces.some((s) => s.status === STATUS.FAILED)) return "failed";
  if (!surfaces.length) return "no-ui";
  const verified = surfaces.filter((s) => s.status === STATUS.VERIFIED).length;
  if (!verified) return "unverified";
  return verified === surfaces.length ? "verified" : "partial";
}

/** { verified, total, unverified: [{id, status, reason}] }: what `verdict` hides when it is `partial`. */
export function coverageOf(surfaces) {
  const unverified = surfaces.filter((s) => s.status !== STATUS.VERIFIED).map(({ id, status, reason }) => ({ id, status, reason }));
  return { verified: surfaces.length - unverified.length, total: surfaces.length, unverified };
}

export const verdictPasses = (verdict, { allowUnverified = false } = {}) => verdict === "verified" || verdict === "partial" || verdict === "no-ui" || (verdict === "unverified" && allowUnverified);

/** Console block for the surface table. */
export function formatSurfaceReport({ surfaces, verdict }) {
  const { verified, total, unverified } = coverageOf(surfaces);
  const coverage = verdict === "partial" ? ` (${verified} of ${total} surfaces verified; NOT verified: ${unverified.map((u) => u.id).join(", ")})` : "";
  const lines = surfaces.length
    ? surfaces.map((s) => `  ${s.status.padEnd(12)} ${s.id.padEnd(24)} ${s.kind.padEnd(14)} ${s.reason ?? ""}`.trimEnd())
    : [verdict === "no-ui" ? "  no UI surfaces: the plugin contributes no modes, views, settings or declared surfaces" : "  not evaluated"];
  return ["surfaces:", ...lines, `plugin UI: ${verdict}${coverage}`].join("\n");
}
