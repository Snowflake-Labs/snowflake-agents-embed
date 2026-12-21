#!/usr/bin/env bash
# Apply Path A ALTER SECRET SQL from apps/powerbi/.env. Default is --apply with
# a mktemp file that is deleted after `snow sql --silent`. --keep / -o write a review file instead.
#   bash apps/powerbi/scripts/fill-dev-secrets.sh [-c <conn>] [--keep | -o FILE]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/powerbi/.env}"
[[ -f "$ENV_FILE" ]] || { echo "no apps/powerbi/.env found" >&2; exit 1; }

OUT=""
APPLY=1
KEEP=0
CONN=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--output) OUT="$2"; KEEP=1; APPLY=0; shift 2 ;;
    --keep) KEEP=1; APPLY=0; shift ;;
    --apply) APPLY=1; shift ;;
    -c|--connection) CONN="$2"; shift 2 ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$OUT" ]]; then
  if [[ "$KEEP" == 1 ]]; then
    OUT="${REPO_ROOT}/temp/alter-powerbi-secrets.sql"
  else
    OUT="$(mktemp "${TMPDIR:-/tmp}/alter-powerbi-secrets.XXXXXX.sql")"
  fi
fi
if [[ "$APPLY" == 1 ]]; then
  trap 'rm -f "$OUT"' EXIT
fi
# The file holds secrets: owner-only, also for --keep / -o.
umask 077
mkdir -p "$(dirname "$OUT")"

# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
# snow_sql: -c, else SNOWFLAKE_CONNECTION from the .env, else the snow default connection.
source "${REPO_ROOT}/scripts/lib/snow.sh"

sql_str() {
  local value="$1"
  value="${value//\'/\'\'}"
  printf "'%s'" "$value"
}

SNOWFLAKE_PAT="$(envval SNOWFLAKE_PAT)"
DEFAULT_AGENT_FQN="$(envval DEFAULT_AGENT_FQN)"
AGENT_ALLOW_LIST="$(envval AGENT_ALLOW_LIST)"
[[ -n "$AGENT_ALLOW_LIST" ]] || AGENT_ALLOW_LIST='[]'
AUTH_MODE="$(envval POWERBI_AUTH_MODE)"; AUTH_MODE="${AUTH_MODE:-entra-sso}"
# Only pat / local-pat containers read the SNOWFLAKE_PAT secret; entra-sso (service_spec.yml) does not mount it.
if [[ -z "$SNOWFLAKE_PAT" ]]; then
  [[ "$AUTH_MODE" == entra-sso ]] || { echo "SNOWFLAKE_PAT is not set (POWERBI_AUTH_MODE=${AUTH_MODE} needs it)" >&2; exit 1; }
  echo "SNOWFLAKE_PAT is empty: leaving that secret unchanged (entra-sso does not use it)"
fi
[[ -n "$DEFAULT_AGENT_FQN" ]] || { echo "DEFAULT_AGENT_FQN is not set" >&2; exit 1; }

{
  [[ -z "$SNOWFLAKE_PAT" ]] || echo "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.SNOWFLAKE_PAT SET SECRET_STRING = $(sql_str "$SNOWFLAKE_PAT");"
  echo "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.DEFAULT_AGENT_FQN SET SECRET_STRING = $(sql_str "$DEFAULT_AGENT_FQN");"
  echo "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.AGENT_ALLOW_LIST SET SECRET_STRING = $(sql_str "$AGENT_ALLOW_LIST");"
} > "$OUT"

if [[ "$APPLY" == 1 ]]; then
  # --silent: without it snow echoes every statement, secrets included.
  snow_sql --silent -f "$OUT" >/dev/null || { echo "applying the secrets failed; temp file removed, re-run to retry" >&2; exit 1; }
  echo "secrets applied"
else
  echo "wrote $OUT (not applied)"
fi
