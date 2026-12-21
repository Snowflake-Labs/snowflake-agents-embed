#!/usr/bin/env bash
# Read-only check of apps/servicenow/.env. Never prints a value.
#   validate-env.sh [--live] [-c <conn>]
#   --live  also checks the Worker's secret names, probes the edge for drift between .env and what is deployed
#           (/healthz, /session/info mode, /embed/ frame-ancestors, /api/config through SPCS), gets an OAuth token
#           from the instance and reads the app's x_<scope>.edge_url, and runs read-only Snowflake checks (account,
#           the role's agent and endpoint grants, no secret grants, AGENTS_SN_SVC's network policy). Probes mint no session.
#   -c      snow connection for --live (default: SNOWFLAKE_CONNECTION in .env)
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/servicenow/.env}"
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/snow.sh"
LIVE=0; CONN="${CONN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) CONN="${2:-}"; [[ -n "$CONN" ]] || { echo "-c needs a value" >&2; exit 2; }; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
need() { [[ -n "$(envval "$1")" ]] && ok "$1" || fail "$1 is missing"; }
minlen() { local v; v="$(envval "$1")"; [[ -z "$v" ]] && return 0; (( ${#v} >= $2 )) && ok "$1 length" || fail "$1 is shorter than $2 chars"; }
origin_ok() { [[ "$(envval "$1")" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; }
KINDS=" openRecord openList openUrl addWorkNote addComment updateField createRecord "
kinds_ok() { local k; for k in $(envval "$1" | tr ',' ' '); do [[ "$KINDS" == *" $k "* ]] || { fail "$1 has unknown kind $k"; return 0; }; done; ok "$1"; }

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (copy apps/servicenow/.env.example)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
[[ "$perm" =~ ^[46]00$ ]] && ok ".env permissions $perm" || warn ".env permissions are $perm (chmod 600)"

echo "Core"
need SNOWFLAKE_ACCOUNT
mode="$(envval SERVICENOW_AUTH_MODE)"
case "$mode" in
  local-pat|pat|keypair-service|external-oauth|snowflake-oauth) ok "SERVICENOW_AUTH_MODE=$mode" ;;
  *) fail "SERVICENOW_AUTH_MODE=$mode (expected external-oauth|snowflake-oauth|pat|keypair-service|local-pat)" ;;
esac
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;; *) fail "NETWORK_MODE=$net" ;; esac

echo "ServiceNow instance"
inst="$(envval SERVICENOW_INSTANCE_URL)"
[[ "$inst" =~ ^https://[A-Za-z0-9.-]+$ ]] && ok SERVICENOW_INSTANCE_URL || fail "SERVICENOW_INSTANCE_URL must be a bare https origin"
scope="$(envval SERVICENOW_SCOPE)"
[[ "$scope" =~ ^x_[a-z0-9_]+$ && ${#scope} -le 18 ]] && ok "SERVICENOW_SCOPE" || fail "SERVICENOW_SCOPE must be x_<vendor prefix>_<name>, at most 18 characters"
if [[ -n "$(envval SERVICENOW_OAUTH_CLIENT_ID)" ]]; then
  ok SERVICENOW_OAUTH_CLIENT_ID; need SERVICENOW_OAUTH_CLIENT_SECRET
elif [[ -n "$(envval SERVICENOW_USERNAME)" ]]; then
  warn "no SERVICENOW_OAUTH_CLIENT_ID: scripts fall back to basic auth, which new instances block on the REST API"
else
  fail "SERVICENOW_OAUTH_CLIENT_ID/SECRET (or SERVICENOW_USERNAME/PASSWORD) is missing"
fi

echo "Edge"
# deploy-spcs.sh --create runs before the service (and so its ingress URL) exists.
if [[ "${VALIDATE_FOR:-}" == spcs-create && -z "$(envval SPCS_BASE)" ]]; then
  warn "SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"
else
  need SPCS_BASE
fi
need SPCS_PAT; need ALLOWED_ORIGIN
IFS=',' read -ra origins <<<"$(envval ALLOWED_ORIGIN)"
listed=0
for o in ${origins[@]+"${origins[@]}"}; do
  o="${o// /}"; [[ -z "$o" ]] && continue
  [[ "$o" =~ ^https://[^/]+$ ]] && ok "ALLOWED_ORIGIN entry $o" || fail "ALLOWED_ORIGIN entry '$o' must be a bare https origin"
  [[ "$o" == "${inst%/}" ]] && listed=1
done
[[ -z "$inst" || "$listed" == 1 ]] || warn "ALLOWED_ORIGIN does not list SERVICENOW_INSTANCE_URL: the instance cannot frame the chat"
if [[ "$net" != public ]]; then
  vpc="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -z "$vpc" || "$vpc" == REPLACE_* ]] && fail "SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=$net" || ok SPCS_VPC_SERVICE_ID
fi
minlen EDGE_SESSION_SECRET 32
[[ -z "$(envval EDGE_SESSION_SECRET)" ]] && warn "EDGE_SESSION_SECRET is unset (set-edge-secrets.sh generates it)"
edge="$(envval SERVICENOW_EDGE_URL)"
[[ -n "$edge" ]] && { origin_ok SERVICENOW_EDGE_URL && ok SERVICENOW_EDGE_URL || fail "SERVICENOW_EDGE_URL must be a bare https origin"; } \
  || fail "SERVICENOW_EDGE_URL is missing (the bridge page frames <edge>/embed/)"

echo "Auth ($mode)"
case "$mode" in
  local-pat|pat|keypair-service) need SERVICENOW_SHARED_SECRET; minlen SERVICENOW_SHARED_SECRET 32 ;;
esac
case "$mode" in
  external-oauth)
    need SERVICENOW_JWT_AUDIENCE
    claim="$(envval SERVICENOW_USER_CLAIM)"
    case "${claim:-user_name}" in email|user_name|employee_number) ok "SERVICENOW_USER_CLAIM=${claim:-user_name}" ;; *) fail "SERVICENOW_USER_CLAIM=$claim" ;; esac
    [[ -z "$(envval SERVICENOW_JWT_PUBLIC_KEY)" ]] && warn "SERVICENOW_JWT_PUBLIC_KEY is unset (run setup-cert.sh)" || ok SERVICENOW_JWT_PUBLIC_KEY ;;
  snowflake-oauth)
    need OAUTH_CLIENT_ID; need OAUTH_CLIENT_SECRET
    ru="$(envval OAUTH_REDIRECT_URI)"
    [[ -z "$ru" || "$ru" == "${edge%/}/oauth/callback" ]] && ok "OAUTH_REDIRECT_URI" || warn "OAUTH_REDIRECT_URI is not <SERVICENOW_EDGE_URL>/oauth/callback" ;;
  keypair-service)
    need SNOWFLAKE_USER
    [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]] && ok SNOWFLAKE_PRIVATE_KEY || fail "SNOWFLAKE_PRIVATE_KEY (or _FILE) is missing" ;;
esac
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] && warn "ALLOW_INSECURE_AUTH_MODE=1 (dev only)"
[[ "$(envval SERVICENOW_ALLOW_LOCALHOST_ORIGIN)" == 1 ]] && warn "SERVICENOW_ALLOW_LOCALHOST_ORIGIN=1 (dev only)"

echo "Write-back"
kinds_ok SERVICENOW_WRITEBACK_KINDS
[[ "$(envval SERVICENOW_ALLOW_WRITEBACK)" == true || -z "$(envval SERVICENOW_WRITEBACK_KINDS)" ]] \
  || warn "SERVICENOW_WRITEBACK_KINDS is set but SERVICENOW_ALLOW_WRITEBACK is not true: the edge ceiling denies every kind"

if (( LIVE )); then
  echo "Live"
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-servicenow}"
  wenv=(); [[ "$net" == public ]] || wenv=(--env privatelink)
  repush="bash apps/servicenow/scripts/set-edge-secrets.sh --$net"
  names="$(cd "${REPO_ROOT}/packages/servicenow-edge" && npx wrangler secret list --name "$worker" ${wenv[@]+"${wenv[@]}"} 2>/dev/null || true)"
  if [[ "$names" == *'"name"'* ]]; then
    expect=(SPCS_BASE SPCS_PAT ALLOWED_ORIGIN SERVICENOW_AUTH_MODE EDGE_SESSION_SECRET)
    case "$mode" in
      external-oauth) expect+=(SERVICENOW_JWT_PUBLIC_KEY SERVICENOW_JWT_ISSUER SERVICENOW_JWT_AUDIENCE) ;;
      pat|keypair-service) expect+=(SERVICENOW_SHARED_SECRET) ;;
    esac
    for k in "${expect[@]}"; do
      [[ "$names" == *"\"$k\""* ]] && ok "Worker secret $k" || fail "Worker $worker has no secret $k: $repush"
    done
  else
    warn "could not list secrets of Worker $worker (Node edge, not logged in to wrangler, or wrong EDGE_WORKER_NAME); skipped"
  fi

  if [[ -z "$edge" ]]; then fail "SERVICENOW_EDGE_URL is required for --live"
  else
    e="${edge%/}"
    body="$(mktemp)"; trap 'rm -f "$body"' EXIT
    probe() { local c; c="$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$@" 2>/dev/null || true)"; printf '%s' "${c:-000}"; }
    code="$(probe "$e/healthz")"
    [[ "$code" == 200 ]] && ok "edge /healthz $code" || fail "edge /healthz $code (SERVICENOW_EDGE_URL wrong or edge down)"
    code="$(probe "$e/session/info")"
    if [[ "$code" == 200 ]] && grep -q "\"mode\":\"$mode\"" "$body"; then ok "edge SERVICENOW_AUTH_MODE=$mode"
    else fail "edge /session/info $code or a different mode than .env ($mode): $repush"; fi
    hdr="$(curl -sS -o /dev/null -D - --max-time 15 "$e/embed/" 2>/dev/null | tr -d '\r' | grep -i '^content-security-policy:' || true)"
    [[ -z "$inst" || "$hdr" == *"$inst"* ]] && ok "edge /embed/ frame-ancestors lists the instance" || fail "edge /embed/ frame-ancestors does not list $inst: $repush"
    code="$(probe -H "Origin: $e" -H 'Sec-Fetch-Site: same-origin' "$e/api/config")"
    case "$code" in
      200)
        ok "edge reaches the container (/api/config 200): SPCS_BASE and SPCS_PAT work"
        grep -q "\"authMode\":\"$mode\"" "$body" && ok "container SERVICENOW_AUTH_MODE=$mode" \
          || fail "container auth mode differs from .env SERVICENOW_AUTH_MODE=$mode: recreate the service or edit its spec" ;;
      401|403)
        # A user-token mode container has no token here and answers 401 {"error":...}; an SPCS ingress
        # refusal is a 401 with "responseType":"ERROR_UNAUTHORIZED" and no "error" key.
        if [[ "$code" == 401 && ( "$mode" == external-oauth || "$mode" == snowflake-oauth ) ]] && grep -q '"error":' "$body" && ! grep -q '"responseType"' "$body"; then
          ok "edge reaches the container (/api/config 401 without a user session, expected in $mode mode)"
        else fail "SPCS ingress refused the edge (/api/config $code): SPCS_PAT drift or expired; mint a PAT, set SPCS_PAT, then $repush"; fi ;;
      502|503|504|530) fail "edge cannot reach SPCS (/api/config $code): SPCS_BASE drift or the service is suspended" ;;
      000) fail "edge /api/config unreachable" ;;
      *) fail "edge /api/config $code" ;;
    esac
  fi

  if [[ -n "$inst" && -n "$scope" ]]; then
    out="$( (source "${REPO_ROOT}/scripts/lib/log.sh"; source "${REPO_ROOT}/apps/servicenow/scripts/lib/sn.sh"
      sn_init >/dev/null; trap sn_cleanup EXIT
      v="$(SN_ALLOW_FAIL=1 sn_find sys_properties "name=$scope.edge_url" value)"; printf '%s|%s' "$(sn_status)" "$v") 2>&1 | tail -1)"
    st="${out%%|*}"; val="${out#*|}"
    if [[ "$st" == 200 ]]; then
      ok "instance OAuth token and Table API"
      [[ "$val" == "${edge%/}" ]] && ok "$scope.edge_url matches SERVICENOW_EDGE_URL" || fail "$scope.edge_url is '${val}' (run deploy-sn.sh --update)"
    else
      fail "instance check failed: $out"
    fi
  fi

  echo "Snowflake (read-only)"
  if command -v snow >/dev/null && command -v python3 >/dev/null; then
    source "${REPO_ROOT}/scripts/lib/live-checks.sh"
    role="$(envval SNOWFLAKE_AGENTS_ROLE)"
    live_snowflake_checks "${role:-AGENTS_SN_USER}" "$(envval DEFAULT_AGENT_FQN)" AGENTS_SN_SVC AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN
  else
    warn "snow or python3 not on PATH; Snowflake checks skipped"
  fi
fi
echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
