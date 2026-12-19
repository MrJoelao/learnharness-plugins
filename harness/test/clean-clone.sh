#!/usr/bin/env bash
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/lh-clean-clone.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT

if ! git ls-remote https://github.com/MrJoelao/learnharness.git HEAD >/dev/null 2>&1 || ! npm ping >/dev/null 2>&1; then
  echo 'SKIP clean-clone install: host repository or npm registry is unreachable'
  exit 0
fi

git clone --no-hardlinks "$repo" "$tmp/repo"
cd "$tmp/repo"
npm ci
npm run plugin:setup
npm run plugin:doctor
