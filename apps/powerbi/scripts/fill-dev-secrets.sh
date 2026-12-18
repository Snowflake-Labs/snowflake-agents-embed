#!/usr/bin/env bash
# Apply Path A ALTER SECRET SQL from apps/powerbi/.env. Default is --apply with
# a mktemp file that is deleted after `snow sql --silent`.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${REPO_ROOT}/apps/powerbi/.env"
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
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$OUT" ]]; then
  if [[ "$KEEP" == 1 ]]; then
    OUT="${REPO_ROOT}/temp/alter-tableau-secrets.sql"
  else
    OUT="$(mktemp "${TMPDIR:-/tmp}/alter-tableau-secrets.XXXXXX.sql")"
  fi
fi
if [[ "$APPLY" == 1 ]]; then
  trap 'rm -f "$OUT"' EXIT
fi

# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"

sql_str() {
  local value="$1"
  value="${value//\'/\'\'}"
  printf "'%s'" "$value"
}

SNOWFLAKE_PAT="$(envval SNOWFLAKE_PAT)"
DEFAULT_AGENT_FQN="$(envval DEFAULT_AGENT_FQN)"
AGENT_ALLOW_LIST="$(envval AGENT_ALLOW_LIST)"
[[ -n "$AGENT_ALLOW_LIST" ]] || AGENT_ALLOW_LIST='[]'
[[ -n "$SNOWFLAKE_PAT" ]] || { echo "SNOWFLAKE_PAT is not set" >&2; exit 1; }
[[ -n "$DEFAULT_AGENT_FQN" ]] || { echo "DEFAULT_AGENT_FQN is not set" >&2; exit 1; }

{
  echo "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.SNOWFLAKE_PAT SET SECRET_STRING = $(sql_str "$SNOWFLAKE_PAT");"
  echo "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.DEFAULT_AGENT_FQN SET SECRET_STRING = $(sql_str "$DEFAULT_AGENT_FQN");"
  echo "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.AGENT_ALLOW_LIST SET SECRET_STRING = $(sql_str "$AGENT_ALLOW_LIST");"
} > "$OUT"

snow_sql() {
  if [[ -n "$CONN" ]]; then
    snow sql -c "$CONN" --silent --enable-templating none "$@"
  else
    snow sql --silent --enable-templating none "$@"
  fi
}

if [[ "$APPLY" == 1 ]]; then
  snow_sql -f "$OUT"
  echo "secrets applied"
else
  echo "wrote $OUT (not applied)"
fi
