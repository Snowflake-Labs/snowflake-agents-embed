#!/usr/bin/env bash
# Read-only check of apps/slack/.env. --live also probes the edge /healthz. Never prints values.
#   bash apps/slack/scripts/validate-env.sh [--live]
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/slack/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
LIVE=0
for a in "$@"; do
  case "$a" in
    --live) LIVE=1 ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
need() { if [[ -n "$(envval "$1")" ]]; then ok "$1"; else fail "$1 is missing"; fi; }
minlen() {
  local v; v="$(envval "$1")"
  [[ -z "$v" ]] && return 0
  if (( ${#v} >= $2 )); then ok "$1 length"; else fail "$1 is shorter than $2 chars"; fi
}
prefix() { # KEY PREFIX
  local v; v="$(envval "$1")"
  [[ -z "$v" ]] && return 0
  if [[ "$v" == "$2"* ]]; then ok "$1 is a $2 token"; else fail "$1 must start with $2"; fi
}
not_placeholder() { # KEY
  local v; v="$(envval "$1")"
  if [[ -z "$v" || "$v" == REPLACE_* ]]; then fail "$1 is unset or a placeholder"; else ok "$1"; fi
}

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (copy apps/slack/.env.example, or run apps/slack/scripts/sync-env.sh)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
if [[ "$perm" =~ ^[46]00$ ]]; then ok ".env permissions $perm"; else warn ".env permissions are $perm (chmod 600)"; fi

echo "Core"
need SNOWFLAKE_ACCOUNT
need DEFAULT_AGENT_FQN
need SLACK_QUERY_WAREHOUSE
mode="$(envval SLACK_AUTH_MODE)"; mode="${mode:-snowflake-oauth}"
case "$mode" in
  snowflake-oauth|external-oauth|keypair-service|pat|local-pat) ok "SLACK_AUTH_MODE=$mode" ;;
  *) fail "SLACK_AUTH_MODE=$mode (expected snowflake-oauth|external-oauth|keypair-service|pat|local-pat)" ;;
esac
per_user=0; [[ "$mode" == snowflake-oauth || "$mode" == external-oauth ]] && per_user=1
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in
  public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;;
  *) fail "NETWORK_MODE=$net (expected public|hybrid|privatelink)" ;;
esac
transport="$(envval SLACK_TRANSPORT)"; transport="${transport:-http}"
case "$transport" in
  http) ok "SLACK_TRANSPORT=http" ;;
  socket) fail "SLACK_TRANSPORT=socket is local dev only (.env.dev); the deployed service needs http" ;;
  *) fail "SLACK_TRANSPORT=$transport (expected http)" ;;
esac

echo "Slack app"
need SLACK_SIGNING_SECRET
need SLACK_BOT_TOKEN
prefix SLACK_BOT_TOKEN xoxb-
need SLACK_TEAM_ID
team="$(envval SLACK_TEAM_ID)"
if [[ -n "$team" ]]; then
  if [[ "$team" =~ ^T[A-Z0-9]{1,20}$ ]]; then ok "SLACK_TEAM_ID is a team id"; else fail "SLACK_TEAM_ID must be the workspace id (T…, from auth.test)"; fi
fi
[[ -n "$(envval SLACK_BOT_USER_ID)" ]] && ok "SLACK_BOT_USER_ID" || warn "SLACK_BOT_USER_ID is unset (the bot resolves it with auth.test)"
if (( per_user )); then need SLACK_CLIENT_ID; need SLACK_CLIENT_SECRET; fi

echo "Edge"
need EDGE_PUBLIC_URL
edge="$(envval EDGE_PUBLIC_URL)"
if [[ -n "$edge" ]]; then
  if [[ "$edge" =~ ^https://[^/]+$ ]]; then ok "EDGE_PUBLIC_URL is a bare https origin"; else fail "EDGE_PUBLIC_URL must be a bare https origin (no path)"; fi
  [[ "$edge" == *.pages.dev ]] && fail "EDGE_PUBLIC_URL is a pages.dev host; the edge deploys as a Worker"
fi
need SPCS_BASE
need SPCS_PAT
IFS=',' read -ra origins <<<"$(envval ALLOWED_ORIGIN)"
for o in ${origins[@]+"${origins[@]}"}; do
  o="${o// /}"; [[ -z "$o" ]] && continue
  if [[ "$o" =~ ^https://[^/]+$ ]]; then ok "ALLOWED_ORIGIN entry $o"; else fail "ALLOWED_ORIGIN entry '$o' must be a bare https origin"; fi
done
not_placeholder SLACK_KV_NAMESPACE_ID
if [[ "$net" == privatelink || "$net" == hybrid ]]; then not_placeholder SPCS_VPC_SERVICE_ID; fi
minlen EDGE_SESSION_SECRET 32
[[ -z "$(envval EDGE_SESSION_SECRET)" ]] && warn "EDGE_SESSION_SECRET is unset (set-edge-secrets.sh generates it)"
if (( per_user )); then
  minlen BOT_LINK_SECRET 32
  [[ -z "$(envval BOT_LINK_SECRET)" ]] && warn "BOT_LINK_SECRET is unset (set-edge-secrets.sh generates it)"
fi

echo "Auth ($mode)"
case "$mode" in
  snowflake-oauth)
    need SNOWFLAKE_ACCOUNT_URL; need SNOWFLAKE_OAUTH_CLIENT_ID; need SNOWFLAKE_OAUTH_CLIENT_SECRET ;;
  external-oauth)
    need EXTERNAL_OAUTH_TENANT_ID; need EXTERNAL_OAUTH_CLIENT_ID; need EXTERNAL_OAUTH_CLIENT_SECRET; need EXTERNAL_OAUTH_SCOPE ;;
  pat|local-pat)
    need SNOWFLAKE_PAT ;;
  keypair-service)
    need SNOWFLAKE_USER
    if [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]]; then ok "SNOWFLAKE_PRIVATE_KEY"
    else fail "SNOWFLAKE_PRIVATE_KEY (or SNOWFLAKE_PRIVATE_KEY_FILE) is missing"; fi
    if [[ "$(envval SLACK_ALLOW_KEYPAIR)" == 1 ]]; then ok "SLACK_ALLOW_KEYPAIR=1"; else fail "SLACK_ALLOW_KEYPAIR=1 is required for keypair-service"; fi ;;
esac
need SLACK_SHARED_SECRET; minlen SLACK_SHARED_SECRET 32
[[ "$mode" == local-pat ]] && warn "SLACK_AUTH_MODE=local-pat is dev only; the server refuses it in production"
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] && warn "ALLOW_INSECURE_AUTH_MODE=1 (CI smoke only)"

ids() { # KEY REGEX WHAT: every comma-separated entry must match
  local e; IFS=',' read -ra _ids <<<"$(envval "$1")"
  for e in ${_ids[@]+"${_ids[@]}"}; do
    e="${e// /}"; [[ -z "$e" ]] && continue
    if [[ "$e" =~ $2 ]]; then ok "$1 entry $e"; else fail "$1 entry '$e' must be $3"; fi
  done
}

echo "Write-back and state"
wb="$(envval SLACK_ALLOW_WRITEBACK)"
case "$wb" in
  ''|0|false) ok "write-back off (default-deny)" ;;
  1|true) ok "SLACK_ALLOW_WRITEBACK=$wb (channels and DMs still opt in)" ;;
  *) fail "SLACK_ALLOW_WRITEBACK=$wb (expected 1, true or empty)" ;;
esac
IFS=',' read -ra kinds <<<"$(envval SLACK_WRITEBACK_KINDS)"
for k in ${kinds[@]+"${kinds[@]}"}; do
  k="${k// /}"; [[ -z "$k" ]] && continue
  case "$k" in
    postMessage|scheduleMessage|createCanvas|openUrl) ok "SLACK_WRITEBACK_KINDS entry $k" ;;
    *) fail "SLACK_WRITEBACK_KINDS entry '$k' (expected postMessage|scheduleMessage|createCanvas|openUrl)" ;;
  esac
done
[[ -n "$(envval SLACK_WRITEBACK_KINDS)" && "$wb" != 1 && "$wb" != true ]] && warn "SLACK_WRITEBACK_KINDS is set but SLACK_ALLOW_WRITEBACK is off"
ids SLACK_WRITEBACK_CHANNELS '^[CG][A-Z0-9]{2,20}$' 'a channel id (C… or G…)'
ids SLACK_CHANNEL_ADMINS '^[UW][A-Z0-9]{2,20}$' 'a user id (U… or W…)'
table="$(envval SLACK_STATE_TABLE)"
if [[ -n "$table" ]]; then
  if [[ "$table" =~ ^[A-Za-z_][A-Za-z0-9_\$]*(\.[A-Za-z_][A-Za-z0-9_\$]*){0,2}$ ]]; then ok "SLACK_STATE_TABLE"
  else fail "SLACK_STATE_TABLE must be an unquoted [DB.][SCHEMA.]TABLE"; fi
elif [[ "$(envval SLACK_SINGLE_REPLICA)" =~ ^(1|true)$ ]]; then
  warn "SLACK_SINGLE_REPLICA=1: in-memory state, lost on restart (one replica only)"
else
  warn "SLACK_STATE_TABLE is unset (service_spec.yml sets it; the server refuses production without it unless SLACK_SINGLE_REPLICA=1)"
fi

if (( LIVE )); then
  echo "Live"
  if [[ -z "$edge" ]]; then fail "EDGE_PUBLIC_URL is required for --live"
  else
    code="$(curl -sS -o /dev/null -w '%{http_code}' "${edge%/}/healthz" || true)"
    if [[ "$code" == 200 ]]; then ok "edge /healthz $code"; else fail "edge /healthz $code"; fi
  fi
fi

echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
