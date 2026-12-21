#!/usr/bin/env bash
# Apply Path A CREATE/ALTER SECRET SQL from apps/slack/.env (or $ENV_FILE). Default is apply: the SQL goes to a
# mktemp file that is removed on exit. --output FILE writes the SQL without applying it. Never echoes values.
#   bash apps/slack/scripts/fill-dev-secrets.sh [-c <conn>] [--apply (default)] [--output FILE]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/slack/.env}"
[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE found" >&2; exit 1; }

OUT=""; APPLY=1; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--output) OUT="${2:?--output needs a path}"; APPLY=0; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$OUT" ]]; then
  OUT="$(mktemp "${TMPDIR:-/tmp}/alter-slack-secrets.XXXXXX")"
  trap 'rm -f "$OUT"' EXIT
elif [[ "$APPLY" == 1 ]]; then
  trap 'rm -f "$OUT"' EXIT
fi

# shellcheck source=../../../scripts/lib/env.sh
source "$REPO_ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$REPO_ROOT/scripts/lib/snow.sh"

die() { echo "$*" >&2; exit 1; }
sql_str() {
  local value="$1"
  value="${value//\'/\'\'}"
  printf "'%s'" "$value"
}
ident() {
  [[ "$1" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "unsafe identifier: $1"
  printf '%s' "$1"
}

SECRET_SCHEMA="$(ident "${SECRET_SCHEMA:-CONFIG}")"
SCHEMA_FQN="AGENTS_SLACK_APP_DB.${SECRET_SCHEMA}"
mode="$(envval SLACK_AUTH_MODE)"; mode="${mode:-snowflake-oauth}"
transport="$(envval SLACK_TRANSPORT)"; transport="${transport:-http}"
SLACK_SIGNING_SECRET="$(envval SLACK_SIGNING_SECRET)"
SLACK_BOT_TOKEN="$(envval SLACK_BOT_TOKEN)"
SLACK_SHARED_SECRET="$(envval SLACK_SHARED_SECRET)"
SNOWFLAKE_PAT="$(envval SNOWFLAKE_PAT)"
DEFAULT_AGENT_FQN="$(envval DEFAULT_AGENT_FQN)"
AGENT_ALLOW_LIST="$(envval AGENT_ALLOW_LIST)"
ALLOWED_ORIGINS="$(envval ALLOWED_ORIGIN)"
[[ -n "$ALLOWED_ORIGINS" ]] || ALLOWED_ORIGINS="$(envval EDGE_PUBLIC_URL)"
[[ -n "$AGENT_ALLOW_LIST" ]] || AGENT_ALLOW_LIST='[]'

[[ -n "$DEFAULT_AGENT_FQN" ]] || die "DEFAULT_AGENT_FQN is not set"
[[ -n "$SLACK_BOT_TOKEN" ]] || die "SLACK_BOT_TOKEN is not set"
[[ "$SLACK_BOT_TOKEN" == xoxb-* ]] || die "SLACK_BOT_TOKEN must be a bot token (xoxb-)"
[[ "$transport" == socket || -n "$SLACK_SIGNING_SECRET" ]] || die "SLACK_SIGNING_SECRET is not set"
# Every mode: the server trusts no edge header without it. Generate with: openssl rand -base64 48
[[ ${#SLACK_SHARED_SECRET} -ge 32 ]] || die "SLACK_SHARED_SECRET (32+ chars) is required (openssl rand -base64 48)"
case "$mode" in
  snowflake-oauth|external-oauth|keypair-service) ;;
  pat|local-pat)
    [[ -n "$SNOWFLAKE_PAT" ]] || die "SNOWFLAKE_PAT is required for $mode" ;;
  *) die "SLACK_AUTH_MODE=$mode is not one of snowflake-oauth|external-oauth|keypair-service|pat|local-pat" ;;
esac

SNOWFLAKE_PRIVATE_KEY="$(envval SNOWFLAKE_PRIVATE_KEY)"
if [[ -z "$SNOWFLAKE_PRIVATE_KEY" ]]; then
  key_file="$(envval SNOWFLAKE_PRIVATE_KEY_FILE)"
  if [[ -n "$key_file" ]]; then
    [[ -f "$key_file" ]] || die "SNOWFLAKE_PRIVATE_KEY_FILE does not exist"
    SNOWFLAKE_PRIVATE_KEY="$(cat "$key_file")"
  fi
fi
[[ "$mode" != keypair-service || -n "$SNOWFLAKE_PRIVATE_KEY" ]] || die "SNOWFLAKE_PRIVATE_KEY (or _FILE) is required for keypair-service"

emit() {
  local name="$1" value="$2"
  [[ -n "$value" ]] || return 0
  local fqn="${SCHEMA_FQN}.${name}"
  echo "CREATE SECRET IF NOT EXISTS ${fqn} TYPE = GENERIC_STRING SECRET_STRING = '';"
  echo "ALTER SECRET ${fqn} SET SECRET_STRING = $(sql_str "$value");"
  echo "GRANT READ ON SECRET ${fqn} TO ROLE SYSADMIN;"
}

( umask 077
{
  echo "CREATE SCHEMA IF NOT EXISTS ${SCHEMA_FQN};"
  echo "GRANT USAGE ON SCHEMA ${SCHEMA_FQN} TO ROLE AGENTS_SLACK_USER;"
  echo "GRANT USAGE ON SCHEMA ${SCHEMA_FQN} TO ROLE SYSADMIN;"
  emit SLACK_SIGNING_SECRET "$SLACK_SIGNING_SECRET"
  emit SLACK_BOT_TOKEN "$SLACK_BOT_TOKEN"
  emit SLACK_BOT_USER_ID "$(envval SLACK_BOT_USER_ID)"
  emit SLACK_TEAM_ID "$(envval SLACK_TEAM_ID)"
  emit SLACK_CHANNEL_ADMINS "$(envval SLACK_CHANNEL_ADMINS)"
  emit SLACK_SHARED_SECRET "$SLACK_SHARED_SECRET"
  emit SHARE_SIGNING_SECRET "$(envval SHARE_SIGNING_SECRET)"
  emit SNOWFLAKE_PAT "$SNOWFLAKE_PAT"
  emit SNOWFLAKE_PRIVATE_KEY "$SNOWFLAKE_PRIVATE_KEY"
  emit DEFAULT_AGENT_FQN "$DEFAULT_AGENT_FQN"
  emit AGENT_ALLOW_LIST "$AGENT_ALLOW_LIST"
  emit ALLOWED_ORIGINS "$ALLOWED_ORIGINS"
  emit SNOWFLAKE_ACCOUNT_NAME "$(envval SNOWFLAKE_ACCOUNT)"
} > "$OUT" )

if [[ "$APPLY" == 1 ]]; then
  command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
  # -c, else SNOWFLAKE_CONNECTION from .env, else the snow default connection (scripts/lib/snow.sh).
  snow_sql --silent -f "$OUT" >/dev/null
  echo "secrets applied to ${SCHEMA_FQN}"
else
  echo "wrote $OUT (not applied; it contains secret values, delete it when done)"
fi
