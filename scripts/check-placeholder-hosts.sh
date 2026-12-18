#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Fails if a tracked file names a real Cloudflare account: a <worker>.<account>.workers.dev or <team>.cloudflareaccess.com
# host whose account or team label is not a placeholder (<...>, example, team, REPLACE_*). Deployments keep real hosts in
# untracked files (.env, wrangler.local.jsonc).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bad="$(git grep -noIE '[A-Za-z0-9<>_-]+\.[A-Za-z0-9<>_-]+\.workers\.dev|[A-Za-z0-9<>_-]+\.cloudflareaccess\.com' -- . ':!**/package-lock.json' \
  | grep -vE ':[^:]*\.(example|<[^>]+>)\.workers\.dev$|:(team|REPLACE[A-Za-z0-9_]*|<[^>]+>)\.cloudflareaccess\.com$' || true)"
if [[ -n "$bad" ]]; then
  echo "real Cloudflare host in a tracked file (use a placeholder such as <worker>.<account>.workers.dev):" >&2
  echo "$bad" >&2
  exit 1
fi
echo "ok  no real workers.dev or cloudflareaccess.com hosts tracked"
