# Plugin dev harness

Code for `npm run plugin:setup | plugin:doctor | plugin:preview | plugin:restart | plugin:stop | plugin:browser | test:ui`. The contract, commands, `dev/harness.json`, testkit, exit codes and security notes live in one place: [`docs/plugin-dev-harness.md`](../docs/plugin-dev-harness.md).

Fixtures under `fixtures/` are framework test subjects, not products. Unit tests: `npm run test:harness`; end to end (real host and Chrome): `npm run test:harness:e2e`.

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
