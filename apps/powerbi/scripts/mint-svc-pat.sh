#!/usr/bin/env bash
# Mint the edge's service PAT AGENTS_POWERBI_INGRESS_PAT on AGENTS_POWERBI_SVC with ROLE_RESTRICTION =
# AGENTS_POWERBI_USER and save it to apps/powerbi/.env as SPCS_PAT (mktemp + mv, mode 0600). Never echoes it.
#   bash apps/powerbi/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace]
# Plan only unless --apply. Refuses when SPCS_PAT is already set or the token exists, unless --replace (which removes
# the old token first). Then run set-svc-network-policy.sh (a PAT needs a user-level network policy),
# set-edge-secrets.sh and deploy-edge.sh. Shared implementation: scripts/lib/pat.sh.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/powerbi/.env}"
HOST_PREFIX=AGENTS_POWERBI
DEFAULT_USER=AGENTS_POWERBI_SVC
PAT_NAME=AGENTS_POWERBI_INGRESS_PAT
ROLE="AGENTS_POWERBI_USER"
PAT_COMMENT='Power BI edge -> SPCS ingress'
for a in "$@"; do
  [[ "$a" == -h || "$a" == --help ]] && { sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }
done
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"
