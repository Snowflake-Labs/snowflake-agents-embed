#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Back up an end-user role's grants before a teardown drops it, and replay them after the re-install.
#   bash scripts/role-grants.sh save   --host <host> [--role ROLE] [--exclude-db DB] [--file F] [-c <conn>]
#   bash scripts/role-grants.sh replay --host <host> [--role ROLE] [--file F] [-c <conn>]
# --host reads apps/<host>/.env (account check, SNOWFLAKE_CONNECTION). The default file is
# apps/<host>/.teardown/<ROLE>.sql (gitignored, 0600). The backup skips secret grants, OWNERSHIP and the --exclude-db
# database (the host's own app database, which the install re-creates). Replay reports objects that no longer exist
# and runs the rest.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/role-grants.sh"

CMD="${1:-}"; [[ $# -gt 0 ]] && shift
HOST=""; ROLE=""; EXCLUDE=""; FILE=""; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:?}"; shift 2 ;;
    --role) ROLE="${2:?}"; shift 2 ;;
    --exclude-db) EXCLUDE="${2:?}"; shift 2 ;;
    --file) FILE="${2:?}"; shift 2 ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '4,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$CMD" == save || "$CMD" == replay ]] || die "usage: role-grants.sh <save|replay> --host <host> [--role ROLE]"
[[ "$HOST" =~ ^[a-z-]+$ && -d "$ROOT/apps/$HOST" ]] || die "--host must name a folder under apps/"
ENV_FILE="$ROOT/apps/$HOST/.env"
[[ -f "$ENV_FILE" ]] || die "no apps/$HOST/.env"
if [[ -z "$ROLE" ]]; then
  case "$HOST" in
    salesforce) ROLE=AGENTS_SFDC_USER ;; servicenow) ROLE=AGENTS_SN_USER ;; web-sdk) ROLE=AGENTS_WEBSDK_USER ;;
    *) ROLE="AGENTS_$(printf '%s' "$HOST" | tr '[:lower:]-' '[:upper:]_')_USER" ;;
  esac
fi
FILE="${FILE:-$ROOT/apps/$HOST/.teardown/${ROLE}.sql}"
require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
if [[ "$CMD" == save ]]; then
  save_role_grants "$ROLE" "$FILE" "$EXCLUDE"
  info "replay after the re-install: bash scripts/role-grants.sh replay --host ${HOST}"
else
  replay_role_grants "$FILE"
fi
