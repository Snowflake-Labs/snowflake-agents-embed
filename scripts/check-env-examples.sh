#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Each app tracks two env templates: .env.example (install keys, plus commented Local development and Self-hosted
# Node edge sections) and .env.test.example (e2e keys). Fails on any other tracked apps/*/.env* file, and on a
# .env.example that would turn on a dev-only setting when copied to .env.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
rc=0
extra="$(git ls-files 'apps/*/.env*' | grep -vE '^apps/[^/]+/\.env(\.test)?\.example$' || true)"
if [[ -n "$extra" ]]; then
  echo "tracked env files other than apps/<host>/.env.example and .env.test.example (fold them into .env.example as a commented section):" >&2
  echo "$extra" >&2
  rc=1
fi
unsafe="$(git ls-files 'apps/*/.env.example' | xargs grep -nE '^(ALLOW_INSECURE_AUTH_MODE=1|[A-Z_]+_ALLOW_LOCALHOST_ORIGIN=1|[A-Z_]+_AUTH_MODE=local-(pat|oauth))' || true)"
if [[ -n "$unsafe" ]]; then
  echo "dev-only setting live in a .env.example (comment it out in the Local development section):" >&2
  echo "$unsafe" >&2
  rc=1
fi
[[ $rc -eq 0 ]] && echo "ok  apps track only .env.example and .env.test.example, with dev settings commented"
exit $rc
