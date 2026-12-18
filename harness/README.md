# Plugin dev harness

Generic preview and UI-test layer for any plugin. Nothing here knows a plugin id; plugins opt in with an optional, dev-only `dev/` folder that is never shipped.

| Command | Purpose |
| --- | --- |
| `npm run plugin:setup` / `plugin:doctor` | Prepare and check the pinned host (`harness/host.json`). |
| `npm run plugin:preview -- [<id>] [--path dir] [--scenario s] [--surface s] [--no-build] [--detach] [--json]` | Build, validate, boot an isolated instance, print URLs and the Agent Browser command. Ctrl+C stops it. `--detach` leaves it running. |
| `npm run plugin:restart -- [<id>]` | Rebuild and restart a detached instance on the same scratch (storage persists). |
| `npm run plugin:stop -- [<scratch>]` | Stop and delete the instance (default: the one in the host lock). |
| `npm run test:ui -- [<id>] [--path dir] [--scenario s] [--a11y-strict] [--update-evidence]` | Generic checks plus the plugin's tests, with evidence in `artifacts/plugin-ui/<id>/<run>/`. |
| `npm run test:harness` / `test:harness:e2e` | Unit tests / real host + Chrome end to end (uses `harness/fixtures/`). |

Plugin resolution: `<id>`, else `--path`, else `LH_PLUGIN`, else the plugin containing the cwd, else the only workspace; otherwise the list is printed and the exit code is 2 (prompts only on a TTY).

Exit codes: `0` ok, `1` failure, `2` usage, `3` invalid bundle, `4` activation error or unknown mode, `5` readiness timeout (3-5 from the host launcher), `6` build failed, `7` validation failed (including `dev/` content inside `dist/`).

## `dev/harness.json`

Optional; validated by `lib/preview-pure.mjs` against `schema/plugin-harness.schema.json`. Without it, one `mode` surface per registered mode plus `settings` are discovered. Views and routes only come from this file.

- `surfaces`: `mode` (`modeId`), `view` (`viewId`, served at `/plugins/<id>/<viewId>`), `settings` (opens the host's plugin settings dialog), `route` (`path`). Optional `ready` CSS selector.
- `scenarios`: `{id, surface?, module, env?}`. The module may export `setup(ctx)` (after the instance is ready) and `teardown(ctx)` (before stop). `ctx = {baseUrl, plugin, scratch, dataDir, surfaces, api:{get,post,put,del,createWorkspace,callPlugin}, restart(), log}`. `env` goes to the host process so a plugin backend can pick its own injected fakes; the host drops names matching `API_KEY|ACCESS_KEY|SECRET|_TOKEN|_AUTH|CREDENTIALS`, so those are rejected. A test that replaces a transport proves rendering only, not backend integration.
- `tests`: globs relative to `dev/`, run with `node --test`. `{path, requires:["network"]}` entries run only with `LH_HARNESS_ALLOW_EXTERNAL=1`.

The harness owns the scratch and everything in it; "reset" means a fresh instance. `ctx.restart()` is available in `test:ui`, not in a foreground preview.

## Testkit

Tests run with `LH_PREVIEW_JSON`, `LH_PREVIEW_URL`, `LH_EVIDENCE_DIR`, `LH_HOST_DIR`, `LH_SCENARIO` and `LH_TESTKIT`. Import the testkit through the variable, so the path is the same for every plugin:

```js
const { connect } = await import(process.env.LH_TESTKIT);
const kit = await connect(); // {preview, browser, page, api, surfaceUrl(id), open(id), theme(mode), captureEvidence(name), restart(), close()}
```

## Generic checks

Per surface, in dark then light theme (switched through the host's appearance setting): load, no "Plugin Error" text, theme applied, screenshot, console errors, HTTP >= 400, page errors; in dark also a keyboard smoke and axe-core (report-only unless `--a11y-strict`). The host disables Tab navigation by design, so the keyboard smoke asserts that focus lands and holds, not Tab order.

Fixtures under `harness/fixtures/` are framework test subjects, not products.
