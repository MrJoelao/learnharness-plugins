# Plugin dev harness

Code for `npm run plugin:setup | plugin:doctor | plugin:preview | plugin:restart | plugin:stop | plugin:browser | test:ui`. The contract, commands, `dev/harness.json`, testkit, exit codes and security notes live in one place: [`docs/plugin-dev-harness.md`](../docs/plugin-dev-harness.md).

Fixtures under `fixtures/` are framework test subjects, not products. Unit tests: `npm run test:harness`; end to end (real host and Chrome): `npm run test:harness:e2e`.

## Surface discovery and the report

Pure logic in `harness/lib/surfaces.mjs` (tests: `harness/test/surfaces.test.mjs`), I/O in `lib/scenario.mjs` (`prepareSession`), `lib/plugin.mjs` (`inspectBundle`) and `lib/browser.mjs` (`pluginContent`). Nothing is plugin-specific.

What the SDK lets a plugin contribute, and what the harness does with it:

| Contribution | Found by | Surface id | Handling |
| --- | --- | --- | --- |
| mode / workspace (`registerMode` backend) | runtime: `GET /api/plugins/modes` | `mode-<modeId>` | opened as a workspace created through the API |
| view (`registerView`) | static scan of `dist/<main>` (literal `id`) | `view-<viewId>` | `/plugins/<plugin>/<viewId>`; a non-literal id is `undetectable` (`view-dynamic`); `ctx.registerView`, `ctx["registerView"]` and `ctx?.registerView` are all parsed, while an alias, destructuring or computed name is reported `undetectable` (`ui-unparsed`), never `no-ui` |
| settings (`registerSettings`) | static scan | `settings` | host dialog via `lh:open-plugin-settings` |
| route | declared only | declared id | any absolute path on the instance |
| action, side panel, top-bar item, selection action, code-block / tool / question / problem renderer, submission interceptor | static scan | `<kind>-<id>` | `undetectable`: needs a host context (placement, selection, chat output) |
| `ui.openDialog / openSurface / openSidePanel / openPopover / openMenu` | static scan | `ui-<kind>` | `undetectable`: opened by an interaction |

The registry lives in the browser's plugin manager and is not exposed, hence the static scan (method names survive minification). `dev/harness.json` stays optional: use it for `route` surfaces, `ready` selectors, scenarios, plugin tests and to give a surface a stable id. A declared surface replaces the discovered one with the same target. Selection (`--surface`, scenario `surface`), `defaultSurface` and ambiguity rules are in the [reference](../docs/plugin-dev-harness.md#preview-surfaces-scenarios).

Report (`report.json` and the console table of `test:ui`): every surface is `verified` (checks passed and `plugin-content` proven), `failed` (a check failed, or a declared surface does not exist), `skipped` (not selected, or the run stopped before it) or `undetectable` (see table, or a route without `ready` whose plugin content cannot be told apart from host UI). `pluginUi` is `failed` > `verified` (every surface verified) > `partial` (some verified, the rest skipped or undetectable: passes, but `coverage` in `report.json` is `{ verified, total, unverified: [{ id, status, reason }] }` and the console line reads `partial (1 of 2 surfaces verified; NOT verified: <ids>)`, so only `verified` means the whole plugin UI was proven) > `no-ui` (nothing contributed: clean pass, browser not started) > `unverified` (UI exists, nothing proven: exit 1 unless `--allow-unverified`). Load, console, HTTP, axe and theme checks run against host pages too, so on their own they never produce `verified`.

## UI checks

Pure decisions (viewports, layout tolerance and attribution, axe attribution, pixel diff, baseline names) in `lib/uicheck-pure.mjs` (tests: `test/uicheck-pure.test.mjs`); measurement in the page in `lib/ui-checks.mjs`; PNG codec for the diff in `lib/png.mjs` (node:zlib, no dependency); interactions for plugin tests in `testkit.mjs`. `test-ui.mjs` only orchestrates and records. Nothing is plugin-specific; `fixtures/fixture-bad-ui` (overflow, missing alt, unnamed button) must keep failing `test:ui`. Behaviour and flags: [reference](../docs/plugin-dev-harness.md#test-ui-and-the-testkit).

## Host version and cache

Modes (`harness/lib/host.mjs`, decision logic in `harness/lib/pure.mjs`, tests in `harness/test/pure.test.mjs`):

| Mode | Selected by | Where it lives | Harness may delete/modify |
| --- | --- | --- | --- |
| pinned | default, `--pinned` | `.cache/host/<sha>` worktree of `harness/host.json` commit | yes (cache only) |
| local | `--host <path>` or `LH_HOST_DIR` | `.cache/host/local-<sha12>` worktree of your checkout's HEAD | worktree only; your checkout is read-only |
| in-place | `--host <path> --in-place` | your checkout | never; setup only inspects it and tells you what to run there |

Rules:
- `plugin:setup` is idempotent: it fetches the pinned commit if missing, checks it out, reinstalls only when the marker (`.lh-harness-ready.json`: commit, node, ABI, platform, lockfiles) differs. A half-finished install has no marker, so the next run repairs it. Worktrees for other commits are pruned unless a preview still runs from them.
- Every deletion goes through `rmOwned`, which refuses paths outside `.cache/host`.
- If `harness/host.json` changes after setup, the cached pinned host is stale. `plugin:preview/stop/restart/browser`, `test:ui` and `sdk:sync` fail with `run npm run plugin:setup -- --pinned`; `plugin:doctor` reports it as a failure. Nothing silently uses the old commit.
- A local host whose checkout moved to another commit is a doctor warning (`--host <path>` refreshes it). An in-place host reports its live HEAD.
- `--pin <sha|ref>` rewrites `host.json`, and restores the previous pin if the new one cannot be fetched or prepared.
- `plugin:doctor` and `plugin:preview` print mode and commit. Doctor also regenerates the SDK from the selected host and diffs it with `shared/sdk` (warning on drift), and compares `harness/sdk-source.json` (written by `sdk:sync`, the host commit the SDK came from) with the selected host.
- `sdk:sync` source order: `--from-learnharness`, `LEARNHARNESS_PATH`, sibling `../learnharness`, then the prepared host. Prefer `npm run sdk:sync -- --from-learnharness .cache/host/<pinned sha>` so the SDK matches the pin, not whatever the sibling checkout has.

## Integration order

Host PRs in `MrJoelao/learnharness` (read-only review; nothing merged here):
- #69 `t3/agentic-ui-testing` (base `dev`): instance lifecycle (`scripts/ui/instance.mjs`, `cli.mjs`), demo profile, `ui:doctor`, agent-browser/axe pins, docs, CI artifacts.
- #71 `feat/plugin-preview` (draft, stacked on #69): `cli.mjs dev|start --plugin`, bundle validation, trust, `restart`, exit codes 3/4/5. This is what the harness calls.

The current pin (`f629915ccf12`) is the head of #71 (`feat/plugin-preview`); confirmed present on the remote with `git ls-remote`.

Order:
1. Merge host #69, then host #71 (retarget to `dev` after #69 lands).
2. Update the pin to the merged commit: `npm run plugin:setup -- --pin <sha>` (use the merge commit on the host's `dev`; ref in `host.json` becomes the branch).
3. `npm run sdk:sync -- --from-learnharness .cache/host/<sha>`, commit `shared/sdk`, workspace `.sdk` dirs and `harness/sdk-source.json`.
4. Full verify: `npm ci`, `npm run plugin:setup`, `npm run plugin:doctor`, `npm run test:harness`, `npm run test:harness:e2e`, plugin typecheck/test/validate.
5. Merge plugins PR #8.

Do not merge #8 while the pin points to a branch commit that may be force-pushed or deleted after the host merges.
