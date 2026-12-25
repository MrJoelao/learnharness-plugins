# Plugin dev harness

The single reference for previewing, testing and reviewing a plugin UI against a real LearnHarness host. Skills (`.claude/skills/plugin-ui-review`, `.agents/skills/plugin-ui-review`), `AGENTS.md`, `README.md`, `t3.json` and `harness/README.md` all point here.

Nothing in `harness/` knows a plugin id. A plugin opts in with an optional, dev-only `dev/` folder that is never shipped.

## Prerequisites

- Git, Node `>=26` (the pin in `harness/host.json` decides), a Chrome or Chromium (`CHROME_PATH` overrides detection), and the OS libraries Chrome needs.
- Linux and macOS need the native libraries required by the installed browser and host addons. Quote paths containing spaces. Temporary directories must be writable and each worktree needs its own writable local cache. Setup requires network access to fetch the pinned host and dependencies.
- Nothing is installed globally. The host checkout, its `node_modules` and Agent Browser live under `.cache/host/` in this repo.

## Onboarding on a fresh clone

```bash
npm ci
npm run plugin:setup     # clones the pinned host (blobless), installs it; fast no-op when ready
npm run plugin:doctor    # read-only checks; exit 0 means ready
```

`plugin:doctor` also reports whether `shared/sdk` matches the pinned host; fix drift with `npm run sdk:sync -- --from-learnharness <host dir>`.

## Local host

By default the host is the commit pinned in `harness/host.json`, checked out in `.cache/host/<sha>`.

| Need | Command |
| --- | --- |
| Use the HEAD commit of your own host checkout (a worktree of it in `.cache/host/local-<sha>`, older `local-*` worktrees are pruned; uncommitted changes are not included) | `npm run plugin:setup -- --host <path>` |
| Use your checkout as is, including uncommitted changes | `npm run plugin:setup -- --host <path> --in-place` (never installs into your checkout: if it lacks `node_modules` or `plugins:setup` output, setup says so and you run the host's own `npm ci` and its `plugins:setup` script there yourself) |
| Back to the pin | `npm run plugin:setup -- --pinned` |
| Re-pin to a ref or sha | `npm run plugin:setup -- --pin <sha\|ref>` (rewrites `harness/host.json`; commit it, then run `plugin:doctor` and `sdk:sync`) |

`LH_HOST_DIR` is the same as `--host`. Two worktrees of this repo each get their own `.cache/host`, so they do not conflict. A host checkout allows one running instance (its lock).

## Preview, surfaces, scenarios

```bash
npm run plugin:preview -- [<id>] [--path dir] [--scenario s] [--surface s] [--no-build] [--detach] [--json]
```

It builds, validates, boots an isolated instance (scratch under `/tmp/lh-run.*`, random free port, never the standing dev server) and prints the URL of every surface plus the browser command. Ctrl+C stops a foreground preview; `--detach` leaves it running. The printed URLs are what you open; the port is dynamic, so `t3.json` has no `previewUrl`.

With `--json` the only thing on stdout is one JSON line; build, validate and boot logs go to stderr (there is no spinner). `npm run` prints its own header on stdout, so to pipe the JSON use `npm run -s plugin:preview -- <id> --detach --json` (or `--silent`), or call `node harness/preview.mjs <id> --detach --json` directly.

Run a harness fixture (or any plugin outside the workspaces) with `--path`, e.g. `npm run plugin:preview -- --path harness/fixtures/fixture-mode --no-build` or `npm run test:ui -- --path harness/fixtures/fixture-view --no-build`.

- Plugin resolution: `<id>`, else `--path`, else `LH_PLUGIN`, else the plugin containing the cwd, else the only workspace. Otherwise the list is printed and the exit code is 2; a prompt appears only on a TTY (so it works in a T3 action terminal, and `LH_PLUGIN=<id>` skips it).
- A surface is a UI contribution the harness can open. Discovered without any file (details and the full contribution table in [`harness/README.md`](../harness/README.md#surface-discovery-and-the-report)): every registered `mode` (runtime API), every `view` and `settings` the built frontend registers (static scan of `registerView({id})` / `registerSettings`). `dev/harness.json` adds `route` surfaces, readiness selectors and overrides. Contributions that only exist inside a host context (actions, side panels, top-bar items, selection actions, code-block/tool/question/problem renderers, dialogs opened by a click) are listed as `undetectable`: cover them from a scenario or plugin test.
- `--surface <id>` selects one surface by id (`mode-<modeId>`, `view-<viewId>`, `settings`, or a declared id); a bare mode/view name works when unique. Unknown or ambiguous names exit 2 listing the candidates. Two surfaces that map to one id are an error naming both. `defaultSurface` may name any discovered surface; it only picks the one the printed browser command points at.
- A scenario is a named starting state (`dev/harness.json` `scenarios`): a module with `setup(ctx)` after the instance is ready and `teardown(ctx)` before stop. `ctx = {baseUrl, plugin, scratch, dataDir, surfaces, api:{get,post,put,del,createWorkspace,callPlugin}, restart(), log}`. `ctx.restart()` is available in `test:ui`, not in a foreground preview. The scenario's `env` is validated once and saved in the scratch (`harness-session.json`), so `ctx.restart()`, the testkit's `restart()` and `plugin:restart` all restart with it; it disappears with the scratch.
- `npm run plugin:restart -- [<id>]` rebuilds and restarts a detached instance on the same scratch (storage persists). `npm run plugin:stop -- [<scratch>]` stops and deletes it (default: the one in the host lock; idempotent). A live foreground preview or `test:ui` run whose owner process still runs in another terminal is refused unless `--force` (`npm run plugin:stop -- --force`); a detached preview and a dead owner stop without it. An instance whose `harness-session.json` has no `owner` (written by an older harness) is never signalled: `plugin:stop` prints the manual command (`kill -- -<pid>; rm -rf <scratch>`). Scenario `teardown` runs on every way an instance ends: `plugin:stop` (detached), Ctrl+C/SIGTERM (foreground; the host CLI runs in its own process group so the terminal's Ctrl+C reaches only the preview wrapper, which runs teardown while the instance still serves and then forwards the signal), the end of `test:ui`, and after a failed or timed-out `setup` (hooks time out after 120 s, `LH_HARNESS_HOOK_TIMEOUT_MS`). A failing teardown is reported and never blocks cleanup (`plugin:stop` exits 1, `test:ui` records a failed `scenario-teardown` check). `test:ui` kills plugin tests that run longer than 10 min (`LH_HARNESS_TESTS_TIMEOUT_MS`) and fails the `plugin-tests` check. `plugin:stop` re-imports the scenario from the plugin's `dev/` and runs teardown with the same API context (`ctx.restart()` is unavailable there); the hook sees the environment of the `plugin:stop` process. Every end also closes the Agent Browser session bound to the instance. A dead instance (killed process, vanished scratch) is detected through the lock, never signalled, and its leftovers are removed by `plugin:stop` or by the next `plugin:preview`; its teardown does not run (the server is gone). `plugin:restart` works on detached previews only; a foreground preview or a `test:ui` run is refused. `--surface` / a scenario `surface` opens only that surface (for a mode, only its workspace) and covers only it; without one, all openable surfaces are covered. Reset means a fresh instance.

### `dev/harness.json`

Optional; validated against `harness/schema/plugin-harness.schema.json`. Keys: `surfaces` (`id`, `kind`, `modeId`/`viewId`/`path`, optional `ready` CSS selector), `defaultSurface` (any discovered surface id), `scenarios` (`{id, description?, surface?, module, env?}`), `tests` (globs relative to `dev/`, run with `node --test`; `{path, requires:["network"]}` runs only with `LH_HARNESS_ALLOW_EXTERNAL=1`). `scenarios[].env` goes to the host process so a plugin backend can pick its own injected fakes; names matching `API_KEY|ACCESS_KEY|SECRET|_TOKEN|_AUTH|CREDENTIALS` are rejected. `npm run create:plugin` writes a minimal file for `library` and `tool` (a view surface) and none for `lab` (the mode is discovered).

## Shared agent procedure

Claude Code, Codex and Antigravity follow the same steps; their skill files only point here. Identify the plugin and its scenario/surface, run `npm run plugin:doctor` and resolve required failures, then start `npm run plugin:preview -- <id> --detach --json`. Read the dynamic surface URL from that JSON (or the scratch's `harness-session.json`); do not assume a port. Use one of the browser modes below to open the surface and reproduce the interaction. Inspect the DOM, screenshot, console, HTTP and JavaScript errors. Edit the plugin, run `npm run plugin:restart -- <id>`, repeat the interaction and capture evidence. Close any tab you opened and run `npm run plugin:stop` even on failure. Then run `npm run test:ui -- <id>` and the plugin's tests; inspect `report.json`, screenshots and logs. Report commands, exit codes and evidence paths. Only update visual baselines explicitly after review.

## Interacting with the preview

1. **T3 browser (preferred inside T3 Code).** Enable Settings -> Browser -> Agent browser access, then start a new session so the agent gets the `preview_*` tools. T3 also picks up the actions in `t3.json`. Both are local T3 settings, not `t3.json` fields. Open the URLs the launcher printed.
2. **Agent Browser fallback.** `npm run plugin:browser -- <agent-browser args>` runs the host's pinned `agent-browser` with its own session (derived from the instance scratch), Chrome from the shared finder and a harness-owned config (`.cache/agent-browser.json`, `autoConnect: false`) passed with `--config`, so `~/.agent-browser/config.json` (autoConnect, cdp, profile, provider, plugins) and `AGENT_BROWSER_*` variables are ignored. Example flow: `npm run plugin:browser -- open <url>`, then wait for the plugin mount (the host hydrates first, so a snapshot taken right after `open` shows "Loading workspace..."): `npm run plugin:browser -- wait "[data-testid=workspace-container] > div"` for a mode, `npm run plugin:browser -- wait "[data-plugin-view-scroll] > div[aria-label]"` for a view, or `wait` for the plugin's own root selector; then `npm run plugin:browser -- snapshot -i`, `npm run plugin:browser -- click @e3`, `npm run plugin:browser -- screenshot artifacts/shot.png`, `npm run plugin:browser -- close`. Enforced: an allowlist of commands (`open goto navigate back forward reload snapshot click dblclick type fill press keyboard hover focus check uncheck select scroll scrollintoview wait screenshot get is find eval console errors close`) and of flags (`--json -i -c -d -s --annotate --by`); everything else is refused, including `--config`, `--engine`, `--args`, `--session`, providers, `--cdp`, `--auto-connect`, `connect`, `auth`, `tab`, `network`, `state`, `batch`, `plugin`. `open`/`goto`/`navigate` targets must be the loopback URL of the running instance (the host's `scripts/ui/target-guard.mjs`). NOT enforced: navigation inside the page after load (a link click, `eval`) is not intercepted; the page is a plugin you trust. `plugin:stop` closes the session.
3. **Puppeteer and testkit.** `npm run test:ui` drives an isolated Chrome using Puppeteer and writes evidence. Plugin-specific tests can use the testkit described below for interactions and assertions.

## Evidence, reproducing bugs, verifying fixes

Evidence lands in `artifacts/plugin-ui/<id>/<run>/` (`report.json`, per-surface `*-dark.png`/`*-light.png`, `axe.json`, `server.log`, `tests.log`); `artifacts/` is git-ignored. Workflow: preview (`--detach`) the scenario that shows the bug, repro, capture a screenshot, edit the source, `plugin:restart`, verify and capture again, `plugin:stop`, then the automated tests (`test:ui`, plugin tests). `test:ui` needs the checkout free: stop the preview first (or `test:ui --stop-preview`). Report command, exit code and evidence path; never claim an unrun check.

## `test:ui` and the testkit

```bash
npm run test:ui -- [<id>] [--path dir] [--scenario s] [--surface s] [--viewport desktop,small,mobile|all] [--a11y-strict] [--visual] [--update-baseline] [--allow-unverified] [--stop-preview] [--update-evidence]
```

Three layers, kept apart:

1. **Generic checks** (this section, no plugin knowledge): run on every selected surface.
2. **Integration checks**: scenarios (`dev/scenarios`, seed through the real plugin API) and the testkit's `restartAndReopen` / `api.callPlugin`.
3. **Plugin-specific tests**: `dev/tests/*.test.mjs` (`node --test`), the only place for domain interactions.

Generic checks per surface. The first viewport is the primary one (both themes, via the host's appearance setting): load, no "Plugin Error" text, theme applied, screenshot, console errors, HTTP >= 400, page errors, axe-core in dark and light, a keyboard check inside the plugin container (the host disables Tab navigation by design, so it asserts focus lands on a plugin control and holds; there is no focus ring to require, see the no-ring law in `AGENTS.md`), and for settings a dialog-focus check (focus inside, Escape closes). Every viewport also gets, in dark, a `layout` check and a screenshot (`<surface>-<viewport>-dark.png`; the primary viewport keeps `<surface>-<theme>.png`).

- **Viewports**: `--viewport` (names or `all`), else `viewports` in `dev/harness.json` (built-in `desktop` 1280x800, `small` 800x600, `mobile` 390x844, or `{name,width,height}`), else `desktop,small`. `mobile` is opt-in: the host's own dialogs are cramped at 390px.
- **Layout** (`layout` check): horizontal overflow (container or page), clipped content (`overflow:hidden` boxes with more content than they show; opt out with `data-lh-allow-clip`), unreachable controls (outside the window after scrolling into view, or covered), a collapsed plugin container. 2px tolerance.
- **Attribution**: the plugin surface container is `[data-testid="workspace-container"]` (mode), `[data-plugin-view-scroll]` (view), `[role="dialog"] .lh-root` (settings), else the declared `ready` selector; a route without `ready` has no container, so nothing is attributable and everything counts as host. Only plugin-owned findings fail a check. Host-owned findings go to `report.hostIssues` and never change a surface's status, so a host color-contrast violation cannot turn a plugin surface `failed`, and a clean host page cannot make it `verified` (only `plugin-content` proves that).
- **Accessibility**: axe-core (pinned `4.14.1` devDependency; the host's copy is the fallback). A plugin violation is a node inside the container. `report.axe[surface][theme] = {plugin, host}`. Serious/critical plugin violations fail only with `--a11y-strict`; layout findings always fail.
- **Visual regression** (opt-in): `--visual` compares the viewport screenshot with `dev/baselines/<surface>-<viewport>-<theme>.png`. Baselines are written only by `--update-baseline` (review and commit them); a compare run never writes one. No baseline is `SKIPPED` ("no baseline"), not a failure. Tolerance and masking in `dev/harness.json`: `visual: {tolerance: {pixel: 0.1, ratio: 0.001}, mask: [".clock"]}` (masked elements get `visibility:hidden`; animations and caret are frozen). A mismatch saves `visual/<name>-{baseline,actual,diff}.png` in the evidence directory. Same machine and Chrome only: baselines are not portable across OS/fonts.

Evidence is written before the instance stops (and again after). `report.json` adds `viewports`, `layout`, `hostIssues`, `visual` and per-check `viewport`.

The console prints one line per check (`PASS|FAIL|SKIPPED <surface>/<theme> <check>`; a failing check adds its first findings, `axe` shows its violation count even when it passes without `--a11y-strict`), and the final `N failed, K skipped, of M checks` counts exactly those lines. The plugin's `node --test` run must execute at least one passing test: an all-skipped suite fails, and passed, skipped and todo counts are reported separately.

Each surface also gets a `plugin-content` proof (the plugin's visible own content inside the mode workspace, the view mount point or the settings page appeared, or the declared `ready` selector, which must be visible, did; hidden content in a visible wrapper does not count; the private empty slot the host inserts before calling the plugin does not count, and declarative `registerSettings(schema)` rows count as content): a healthy host page is not plugin UI. `report.json` has `surfaces` (each `verified | failed | skipped | undetectable` with a reason) and `pluginUi` and `coverage` (`{ verified, total, unverified: [{ id, status, reason }] }`): `verified` (every surface verified), `partial` (some verified, the listed `unverified` ones are not: passes, read `coverage`), `failed`, `no-ui` (the plugin contributes nothing: clean pass, no browser run) or `unverified` (it has UI but nothing could be proven; exit 1 unless `--allow-unverified`).

Plugin tests run with `LH_PREVIEW_JSON`, `LH_PREVIEW_URL`, `LH_EVIDENCE_DIR`, `LH_HOST_DIR`, `LH_SCENARIO`, `LH_TESTKIT`. Import the kit through the variable:

```js
const { connect } = await import(process.env.LH_TESTKIT);
const kit = await connect(); // {preview, browser, page, api, surfaceUrl(id), open(id), theme(mode), captureEvidence(name), restart(), restartAndReopen(id), close(), ...helpers below}
```

Generic helpers (selectors come from your test; no plugin logic lives in the kit): `click`, `fill`, `press`, `expectVisible`, `expectHidden`, `expectText` (string or RegExp, polls: async updates, results, errors), `waitFor`, `validation(selector)` (`{invalid, message}`), `waitForState({loading, content, empty, error}, name)` (that state is the only visible one), `checkDialog({trigger})` (opens from the keyboard, focus moves in, Escape closes, focus returns), `setViewport(name|{width,height})`, `audit(surfaceId)` (the layout and a11y verdicts above for the current page, split plugin/host), `restartAndReopen(id)` (persistence across a host restart). Frontend/backend integration: act through the UI, then assert both the DOM and `kit.api.callPlugin(...)`.

## Writing scenarios and tests

- Contract: assert what a user or caller observes (DOM, API result, persisted state after `restart()`), not internals.
- Ownership: the harness owns the scratch; a scenario seeds state through the real plugin API (`ctx.api.callPlugin`), not by writing files.
- Adapters and fakes belong at the service boundary (a backend picks a fake from its env). A test that replaces a transport proves rendering only, not backend integration; label it so.
- Keep rendering-only checks in `test:ui`, integration through the real backend in scenarios, and anything needing network behind `requires: ["network"]` (opt-in).
- Simple plugins need no `dev/` at all: discovery plus the generic checks apply.

## Lifecycle and security

One instance per checkout (the lock lives in the cached host's git dir under this checkout's `.cache/`, so worktrees are independent; scratch, port and Agent Browser session are per instance). `plugin:preview` and `test:ui` refuse to start while one is live (exit 8, nothing is touched); a re-pin (`plugin:setup`) keeps the old worktree while a preview runs from it, and starting anything new is refused (exit 8) until that preview is stopped; `test:ui --stop-preview` replaces a live *detached* preview explicitly (its scenario teardown runs; a failing one fails the `test:ui` run with a `replaced-instance-teardown` check) and refuses a foreground preview or `test:ui` run whose owner still lives in another terminal (stop those with Ctrl+C there, or `plugin:stop --force`). `plugin:stop` finds the instance even when `harness/host.json` changed since it started (it searches the recorded and the other harness-owned host worktrees), so a pin bump never strands a running preview; starting new instances still requires `plugin:setup` for the new pin. Only instances with a harness session record (`harness-session.json` in the scratch) are managed: an instance the harness did not start is never stopped, restarted or replaced. Scratch directories are kept on `plugin:restart` and deleted on stop. Never kill by process name or port: `plugin:stop` is the only supported way.

Plugins are trusted local code. The scratch is an isolation of data (separate profile, port, data directory), NOT a filesystem or network sandbox: a plugin under preview can read your files and reach the network. Preview only code you trust. Host, browser and plugin-test children receive an operating-system environment allowlist plus explicit scenario/test variables; ambient credentials are not passed. The allowlist also drops `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`, `NODE_EXTRA_CA_CERTS` and `npm_config_*`: behind a proxy or private CA, opt in by name with `LH_HARNESS_ENV_PASSTHROUGH=HTTPS_PROXY,NODE_EXTRA_CA_CERTS` (comma-separated, exact names). Native Windows is unsupported (`SystemRoot`, `PATHEXT` and similar are not passed); use WSL. Reports and text logs redact known secret values and machine paths where possible; screenshots and plugin-written artifacts can still contain sensitive content, so review them before sharing. The browser wrapper and the host's target guard keep browsers on the loopback instance. `scripts/install-plugin.mjs` defaults to the REAL desktop profile (`~/.config/LearnHarness-forked/data/plugins`); never run it without an explicit scratch target.

## CI

`.github/workflows/plugin-harness.yml` runs on push (main, dev) and pull requests: job `plugins` (build, typecheck, test, validate:all, `test:harness`) and job `harness-e2e` (pinned host, Chrome, `test:harness:e2e`, running in parallel with `plugins` on `ubuntu-24.04` for PRs/dev and on both `ubuntu-24.04` and `macos-latest` on push to `main` or `workflow_dispatch`). Job `host-verify` (the pinned host's own `verify`) runs only on `workflow_dispatch`, on push to main, or when the change touches `harness/**`, `harness/host.json`, the root `package.json` or `package-lock.json`, or the workflow, or when the changed files cannot be listed (renames are not collapsed, so a moved file counts at both paths); otherwise the job summary says it was skipped because host CI already verified that pin. Locally: `npm run test:harness` (fast), `npm run test:harness:e2e` (real host and Chrome, several minutes, includes the scaffolder case). `t3.json` "Verify" is `typecheck`, `test`, `validate:all`, `test:harness`.

## Exit codes

`0` ok, `1` failure, `2` usage, `3` invalid bundle (host), `4` activation error or unknown mode (host), `5` readiness timeout (host), `6` build failed, `7` validation failed (including `dev/` content inside `dist/`), `8` another instance is running in this checkout.

## Rollback

Delete `.cache/` (host, re-created by `plugin:setup`) and `artifacts/`. Revert a re-pin by restoring `harness/host.json` and the synced `shared/sdk`, then `plugin:setup`.

## Platforms and verification status

| Area | Status |
| --- | --- |
| Linux (`ubuntu-24.04`), Node 26, Chrome | Verified in CI (plugin build/typecheck/test/validate, harness e2e and the host's own verify job) |
| macOS (Apple Silicon, `macos-latest`), Node 26, Chrome | Verified in CI (plugin build/typecheck/test/validate and the harness e2e suite); the host verify job (no host e2e) is Linux-only |
| Windows | Native Windows unsupported (the host uses POSIX process groups); WSL is Linux but has not been verified. Install Linux Node, Chrome and native libraries inside WSL. |
| T3 Code, Claude Code with `preview_*` tools | VERIFIED: fixture-mode opened, Increment clicked, counter 0 -> 1 (RPC + backend event), tab closed, instance stopped |
| T3 Code, Codex (gpt-6-luna) | PARTIAL: `preview_*` available, page opened and snapshot taken; interaction not completed |
| T3 Code, Antigravity | NOT VERIFIED (provider quota exhausted during the run) |

## Plugin author checklist

`npm run create:plugin <id> "Name" -- --template=lab|library|tool [--dir <parent>]` (without `--dir` the plugin is registered as an npm workspace; with it, use `--path`). The generated build never copies `dev/` into `dist/`.

## Genericity regression coverage

| Requirement | Existing coverage |
| --- | --- |
| Simple view | `test:ui passes on fixture-view` in `harness/test/e2e.test.mjs` |
| Workspace, mode, backend RPC and persistence | `fixture-mode` seeded scenario in `harness/test/e2e.test.mjs` |
| No harness configuration; runtime scaffold | Scaffolded lab and tool case in `harness/test/e2e.test.mjs` |
| No UI | `a plugin without UI passes cleanly` in `harness/test/e2e.test.mjs` |
| Broken plugin and non-zero result | `a failing plugin test exits 1` and bad UI cases in `harness/test/e2e.test.mjs` |
| Host pin change | `classifyHost: pinned host follows harness/host.json` in `harness/test/pure.test.mjs` |
| Automatic surface selection | `defaultSurface` in `harness/test/surfaces.test.mjs`; discovered mode in `harness/test/e2e.test.mjs` |
| Preview shutdown and detached teardown | Foreground SIGTERM and detached preview cases in `harness/test/e2e.test.mjs` |
| Conflicts and cleanup on error or interrupt | Instance conflict, setup failure, teardown failure and SIGTERM cases in `harness/test/e2e.test.mjs` |
| Clean-clone install | `bash harness/test/clean-clone.sh` clones the committed local HEAD into a temporary directory, then runs `npm ci`, setup and doctor; skips when the host repository or npm registry is unreachable. |
