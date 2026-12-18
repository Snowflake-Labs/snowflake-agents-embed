#!/usr/bin/env bash
# Push edge secrets from apps/slack/.env to the Worker. Generates EDGE_SESSION_SECRET and BOT_LINK_SECRET
# into .env when absent. Dies if the Worker is missing unless --create. Never echoes values.
#   bash apps/slack/scripts/set-edge-secrets.sh [--create]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/slack-edge"
CREATE=0; ENVFLAG=()
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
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
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-slack}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

# Generated once and saved, so rotating any of them is an explicit edit.
TMP=""
trap '[[ -n "$TMP" ]] && rm -f "$TMP"' EXIT
generate() {
  local key="$1"
  [[ -n "$(envval "$key")" ]] && return 0
  TMP="$(mktemp)"
  grep -vE "^[[:space:]]*${key}[[:space:]]*=[[:space:]]*$" "$ENV_FILE" > "$TMP" || true
  printf '\n%s=%s\n' "$key" "$(openssl rand -base64 48 | tr -d '\n')" >> "$TMP"
  cat "$TMP" > "$ENV_FILE"
  rm -f "$TMP"; TMP=""
  echo "  generated $key and saved it to $ENV_FILE"
}
generate EDGE_SESSION_SECRET
generate BOT_LINK_SECRET
generate SLACK_SHARED_SECRET

put() {
  local key="$1" required="$2" val
  val="$(envval "$key")"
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
    put SNOWFLAKE_OAUTH_SCOPE 0 ;;
  external-oauth)
    put EXTERNAL_OAUTH_TENANT_ID 1
    put EXTERNAL_OAUTH_CLIENT_ID 1
    put EXTERNAL_OAUTH_CLIENT_SECRET 1
    put EXTERNAL_OAUTH_SCOPE 1 ;;
esac
echo "ok"
