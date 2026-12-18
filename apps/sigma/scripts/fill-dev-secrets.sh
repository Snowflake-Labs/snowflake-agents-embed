#!/usr/bin/env bash
# Apply Path A ALTER SECRET SQL from apps/sigma/.env (or $ENV_FILE). Default is
# --apply with a mktemp file that is deleted after `snow sql --silent`.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/sigma/.env}"
[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE found" >&2; exit 1; }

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
    OUT="${REPO_ROOT}/temp/alter-sigma-secrets.sql"
  else
    OUT="$(mktemp "${TMPDIR:-/tmp}/alter-sigma-secrets.XXXXXX.sql")"
  fi
fi
if [[ "$APPLY" == 1 ]]; then
  trap 'rm -f "$OUT"' EXIT
fi

# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"

sql_str() {
  local value="$1"
  value="${value//\'/\'\'}"
  printf "'%s'" "$value"
}

ident() {
  local name="$1"
  [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "unsafe identifier: $name" >&2; exit 1; }
  printf '%s' "$name"
}

SECRET_SCHEMA="$(ident "${SECRET_SCHEMA:-CONFIG}")"
SCHEMA_FQN="AGENTS_SIGMA_APP_DB.${SECRET_SCHEMA}"
mode="$(envval SIGMA_AUTH_MODE)"
SIGMA_SHARED_SECRET="$(envval SIGMA_SHARED_SECRET)"
SNOWFLAKE_PAT="$(envval SNOWFLAKE_PAT)"
DEFAULT_AGENT_FQN="$(envval DEFAULT_AGENT_FQN)"
AGENT_ALLOW_LIST="$(envval AGENT_ALLOW_LIST)"
ALLOWED_ORIGINS="$(envval ALLOWED_ORIGIN)"
[[ -n "$ALLOWED_ORIGINS" ]] || ALLOWED_ORIGINS="$(envval ALLOWED_ORIGINS)"
[[ -n "$ALLOWED_ORIGINS" ]] || ALLOWED_ORIGINS="https://app.sigmacomputing.com"
[[ -n "$AGENT_ALLOW_LIST" ]] || AGENT_ALLOW_LIST='[]'
[[ ${#SIGMA_SHARED_SECRET} -ge 32 || -z "$SIGMA_SHARED_SECRET" ]] \
  || { echo "SIGMA_SHARED_SECRET must be at least 32 characters" >&2; exit 1; }
[[ -n "$DEFAULT_AGENT_FQN" ]] || { echo "DEFAULT_AGENT_FQN is not set" >&2; exit 1; }

pat_mode=0
[[ "$mode" == "pat" || "$mode" == "local-pat" ]] && pat_mode=1
if (( pat_mode )); then
  [[ ${#SIGMA_SHARED_SECRET} -ge 32 ]] || { echo "SIGMA_SHARED_SECRET must be at least 32 characters" >&2; exit 1; }
  [[ -n "$SNOWFLAKE_PAT" ]] || { echo "SNOWFLAKE_PAT is not set" >&2; exit 1; }
fi
if [[ "$mode" == "keypair-service" ]]; then
  [[ ${#SIGMA_SHARED_SECRET} -ge 32 ]] || { echo "SIGMA_SHARED_SECRET must be at least 32 characters" >&2; exit 1; }
fi

pem_from_file() {
  local path
  path="$(envval SNOWFLAKE_PRIVATE_KEY_FILE)"
  [[ -n "$path" && -f "$path" ]] || return 0
  cat "$path"
}

SNOWFLAKE_PRIVATE_KEY="$(envval SNOWFLAKE_PRIVATE_KEY)"
[[ -n "$SNOWFLAKE_PRIVATE_KEY" ]] || SNOWFLAKE_PRIVATE_KEY="$(pem_from_file)"

oauth_pem_from_file() {
  local path
  path="$(envval OAUTH_CLIENT_PRIVATE_KEY_FILE)"
  [[ -n "$path" && -f "$path" ]] || return 0
  cat "$path"
}
OAUTH_CLIENT_PRIVATE_KEY="$(envval OAUTH_CLIENT_PRIVATE_KEY)"
[[ -n "$OAUTH_CLIENT_PRIVATE_KEY" ]] || OAUTH_CLIENT_PRIVATE_KEY="$(oauth_pem_from_file)"

emit() {
  local name="$1" value="$2"
  [[ -n "$value" ]] || return 0
  local fqn="${SCHEMA_FQN}.${name}"
  echo "CREATE SECRET IF NOT EXISTS ${fqn} TYPE = GENERIC_STRING SECRET_STRING = '';"
  echo "ALTER SECRET ${fqn} SET SECRET_STRING = $(sql_str "$value");"
  echo "GRANT READ ON SECRET ${fqn} TO ROLE SYSADMIN;"
}

{
  echo "CREATE SCHEMA IF NOT EXISTS ${SCHEMA_FQN};"
  echo "GRANT USAGE ON SCHEMA ${SCHEMA_FQN} TO ROLE AGENTS_SIGMA_USER;"
  echo "GRANT USAGE ON SCHEMA ${SCHEMA_FQN} TO ROLE SYSADMIN;"

  emit SIGMA_SHARED_SECRET "$SIGMA_SHARED_SECRET"
  emit SNOWFLAKE_PAT "$SNOWFLAKE_PAT"
  emit DEFAULT_AGENT_FQN "$DEFAULT_AGENT_FQN"
  emit AGENT_ALLOW_LIST "$AGENT_ALLOW_LIST"
  emit ALLOWED_ORIGINS "$ALLOWED_ORIGINS"
  emit OAUTH_CLIENT_ID "$(envval OAUTH_CLIENT_ID)"
  emit OAUTH_CLIENT_SECRET "$(envval OAUTH_CLIENT_SECRET)"
  emit OAUTH_CLIENT_PRIVATE_KEY "$OAUTH_CLIENT_PRIVATE_KEY"
  emit OAUTH_REDIRECT_URI "$(envval OAUTH_REDIRECT_URI)"
  emit EXTERNAL_OAUTH_ISSUER "$(envval EXTERNAL_OAUTH_ISSUER)"
  emit EXTERNAL_OAUTH_CLIENT_ID "$(envval EXTERNAL_OAUTH_CLIENT_ID)"
  emit EXTERNAL_OAUTH_AUDIENCE "$(envval EXTERNAL_OAUTH_AUDIENCE)"
  emit EXTERNAL_OAUTH_CLIENT_SECRET "$(envval EXTERNAL_OAUTH_CLIENT_SECRET)"
  emit SNOWFLAKE_PRIVATE_KEY "$SNOWFLAKE_PRIVATE_KEY"
  emit SNOWFLAKE_ACCOUNT_NAME "$(envval SNOWFLAKE_ACCOUNT)"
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
