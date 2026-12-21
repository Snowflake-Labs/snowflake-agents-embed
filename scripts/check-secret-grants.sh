#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Fails if a tracked script or SQL file grants READ on a secret to an end-user role (AGENTS_*_USER, APP_USER, PUBLIC):
# end users must not read the service PAT or shared secrets (CLAUDE.md, credential custody). Catches a literal role and
# a `for r in ...` loop on the same line that lists one.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bad="$(git grep -nIE 'READ ON (ALL )?SECRETS?' -- ':!docs' ':!*.md' ':!scripts/check-secret-grants.sh' \
  | grep -E 'AGENTS_[A-Z0-9]+_USER|\bAPP_USER\b|TO (ROLE|APPLICATION ROLE) PUBLIC\b' || true)"
if [[ -n "$bad" ]]; then
  echo "READ on a secret granted to an end-user role (grant it to SYSADMIN, which owns the service):" >&2
  echo "$bad" >&2
  exit 1
fi
echo "ok  no end-user role is granted READ on a secret"
