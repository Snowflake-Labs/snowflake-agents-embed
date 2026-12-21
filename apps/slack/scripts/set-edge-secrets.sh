#!/usr/bin/env bash
# Push edge secrets from apps/slack/.env to the Worker. Generates EDGE_SESSION_SECRET, BOT_LINK_SECRET and
# SLACK_SHARED_SECRET into .env when absent (env_set: mktemp + mv, 0600). In snowflake-oauth mode an unset
# SNOWFLAKE_OAUTH_SCOPE is pushed as session:role:AGENTS_SLACK_USER, so linked sessions are pinned to that role.
# Dies if the Worker is missing unless --create. Never echoes values.
#   bash apps/slack/scripts/set-edge-secrets.sh [--create]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "$ROOT/scripts/lib/env-write.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/slack-edge"
CREATE=0; ENVFLAG=()
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"
net="$(envval NETWORK_MODE)"; net="${net:-public}"
[[ "$net" != public ]] && ENVFLAG=(--env privatelink)
mode="$(envval SLACK_AUTH_MODE)"; mode="${mode:-snowflake-oauth}"
edge="$(envval EDGE_PUBLIC_URL)"
[[ -n "$edge" ]] || die "EDGE_PUBLIC_URL is empty in $ENV_FILE"
host="${edge#https://}"; host="${host%%/*}"
reject_pages_dev_host "$host"
DEFAULT_OAUTH_SCOPE="session:role:AGENTS_SLACK_USER"
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-slack}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

# Generated once and saved, so rotating any of them is an explicit edit.
generate() {
  local key="$1"
  [[ -n "$(envval "$key")" ]] && return 0
  ENV_SET_VAL="$(openssl rand -base64 48 | tr -d '\n')" env_set "$ENV_FILE" "$key"
  echo "  generated $key and saved it to $ENV_FILE"
}
generate EDGE_SESSION_SECRET
generate BOT_LINK_SECRET
generate SLACK_SHARED_SECRET

# put KEY REQUIRED [DEFAULT]: DEFAULT is pushed when KEY is unset in .env.
put() {
  local key="$1" required="$2" val
  val="$(envval "$key")"
  if [[ -z "$val" && -n "${3:-}" ]]; then val="$3"; echo "  default $key=$3 (unset in $ENV_FILE)"; fi
  if [[ -z "$val" ]]; then
    [[ "$required" == 1 ]] && die "$key is empty in $ENV_FILE"
    echo "  skip  $key (unset)"; return 0
  fi
  (cd "$EDGE_DIR" && printf '%s' "$val" | npx wrangler secret put "$key" --name "$WORKER" ${ENVFLAG[@]+"${ENVFLAG[@]}"} >/dev/null)
  echo "  set   $key"
}
put SPCS_BASE 1
put SPCS_PAT 1
put SLACK_AUTH_MODE 0
put SLACK_SIGNING_SECRET 1
put SLACK_TEAM_ID 1
put EDGE_PUBLIC_URL 1
put EDGE_SESSION_SECRET 1
put ALLOWED_ORIGIN 0
put SLACK_SHARED_SECRET 1
case "$mode" in
  snowflake-oauth|external-oauth)
    put BOT_LINK_SECRET 1
    put SLACK_CLIENT_ID 1
    put SLACK_CLIENT_SECRET 1 ;;
esac
case "$mode" in
  snowflake-oauth)
    put SNOWFLAKE_ACCOUNT_URL 1
    put SNOWFLAKE_OAUTH_CLIENT_ID 1
    put SNOWFLAKE_OAUTH_CLIENT_SECRET 1
    # Without a role the edge asks only for refresh_token and the session gets the user's default role.
    put SNOWFLAKE_OAUTH_SCOPE 1 "$DEFAULT_OAUTH_SCOPE" ;;
  external-oauth)
    put EXTERNAL_OAUTH_TENANT_ID 1
    put EXTERNAL_OAUTH_CLIENT_ID 1
    put EXTERNAL_OAUTH_CLIENT_SECRET 1
    put EXTERNAL_OAUTH_SCOPE 1 ;;
esac
echo "ok"
