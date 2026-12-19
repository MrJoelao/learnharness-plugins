---
name: plugin-ui-review
description: Preview, test and review a LearnHarness plugin UI in a real browser. Use to see a plugin running, reproduce a plugin bug, or verify a plugin fix or UI change.
---

# Plugin UI review

Full procedure and rules: `docs/plugin-dev-harness.md`. This is the checklist.

1. `npm run plugin:doctor` and fix required failures (`npm run plugin:setup` prepares the pinned host).
2. `npm run plugin:preview -- <plugin-id> [--scenario <s>] [--surface <s>] --detach`. Pick the plugin, scenario and surface that reproduce the case. Open the URLs it prints, never a fixed port.
3. Drive the real interaction. Use the T3 `preview_*` tools when present and authorized; otherwise the Agent Browser wrapper: `npm run plugin:browser -- open <url>`, `npm run plugin:browser -- snapshot -i`, `npm run plugin:browser -- click @e3`, `npm run plugin:browser -- screenshot artifacts/<name>.png` (own session and config, allowlisted commands, loopback instance only).
4. Capture evidence for the failing and the fixed state (screenshots under `artifacts/`) and open them.
5. Reproduce the bug first, then fix the plugin source, `npm run plugin:restart -- <plugin-id>` to rebuild (storage persists) and verify again.
6. `npm run plugin:stop` (runs the scenario teardown, deletes the scratch). One instance per checkout: `test:ui` and a second preview exit 8 while a preview is live.
7. `npm run test:ui -- <plugin-id>` (viewports desktop+small by default; add `--viewport all`, `--a11y-strict`, `--visual`) and the plugin's own tests. Read `report.json`: plugin findings (`layout`, `axe`) are yours to fix, `hostIssues` are not. Visual baselines change only with an explicit `--update-baseline` after you reviewed the screenshots.

Rules:
- Never write to the real desktop profile: do not run `scripts/install-plugin.mjs` without an explicit scratch target.
- Never `pkill`/`kill` by name or port; use `plugin:stop`.
- Never auto-connect to or import from the user's own browser.
- Stop what you start. Report commands, exit codes and evidence paths; do not claim a check you did not run.
