#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# mint-svc-pat.sh — mint the edge's service PAT AGENTS_TEAMS_INGRESS_PAT on AGENTS_TEAMS_SVC with
# ROLE_RESTRICTION = AGENTS_TEAMS_USER and save it to apps/teams/.env (mktemp + mv, mode 0600). Never echoes it.
#
#   bash apps/teams/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace]
#
# Plan only unless --apply. Refuses when SNOWFLAKE_PAT or SPCS_PAT is already set, or the token already exists,
# unless --replace (which removes the old token first). Teams keeps the PAT as SNOWFLAKE_PAT, which
# set-edge-secrets.sh pushes to the Worker as SPCS_PAT, so both keys are written. Shared implementation:
# scripts/lib/pat.sh. Then run set-edge-secrets.sh and deploy-tab.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/teams/.env}"
HOST_PREFIX=AGENTS_TEAMS
DEFAULT_USER=AGENTS_TEAMS_SVC
PAT_NAME=AGENTS_TEAMS_INGRESS_PAT
ROLE="AGENTS_TEAMS_USER"
PAT_COMMENT='Teams edge -> SPCS ingress'
APPLY=0; REPLACE=0
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '4,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --apply) APPLY=1 ;;
    --replace) REPLACE=1 ;;
  esac
done
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/teams/.env.example)"
# pat.sh guards SPCS_PAT only; Teams' own key is SNOWFLAKE_PAT.
[[ -z "$(envval SNOWFLAKE_PAT)" || "$REPLACE" == 1 ]] \
  || die "SNOWFLAKE_PAT is already set in $ENV_FILE; pass --replace to mint a new one (the old token is removed)"
pat_main "$@"
if (( APPLY )); then
  ENV_SET_VAL="$(envval SPCS_PAT)" env_set "$ENV_FILE" SNOWFLAKE_PAT || die "could not write SNOWFLAKE_PAT to $ENV_FILE"
  info "saved the same token as SNOWFLAKE_PAT; next: set-edge-secrets.sh, then deploy-tab.sh"
fi
