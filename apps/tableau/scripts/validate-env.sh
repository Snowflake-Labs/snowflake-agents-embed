#!/usr/bin/env bash
# Read-only check of apps/tableau/.env.
#   validate-env.sh [--live] [-c <conn>]
#   --live  also curls the edge /healthz and runs read-only Snowflake checks: account, agent and endpoint grants on
#           AGENTS_TABLEAU_USER, no secret grants on it, the AGENTS_TABLEAU_SVC network policy, service READY.
# VALIDATE_FOR=spcs-create (set by deploy-spcs.sh --create) makes a missing SPCS_BASE a warning.
# VALIDATE_FOR=e2e-stack (set by e2e-stack.sh up) makes a missing snowflake-oauth client id and key warnings: the stack
# creates the run's integration and client key after validating.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/tableau/.env}"
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
LIVE=0; CONN="${CONN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
need() { [[ -n "$(envval "$1")" ]] && ok "$1" || fail "$1 is missing"; }
minlen() { local v; v="$(envval "$1")"; [[ -z "$v" ]] && return 0; (( ${#v} >= $2 )) && ok "$1 length" || fail "$1 is shorter than $2 chars"; }

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (run apps/tableau/scripts/sync-env.sh, or copy apps/tableau/.env.example)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
[[ "$perm" =~ ^[46]00$ ]] && ok ".env permissions $perm" || warn ".env permissions are $perm (chmod 600)"

echo "Core"
need SNOWFLAKE_ACCOUNT
need TABLEAU_AUTH_MODE
mode="$(envval TABLEAU_AUTH_MODE)"
case "$mode" in
  local-pat|pat|keypair-service|snowflake-oauth|external-oauth) ok "TABLEAU_AUTH_MODE=$mode" ;;
  *) fail "TABLEAU_AUTH_MODE=$mode (expected local-pat|pat|keypair-service|snowflake-oauth|external-oauth)" ;;
esac
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in
  public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;;
  *) fail "NETWORK_MODE=$net (expected public|hybrid|privatelink)" ;;
esac

echo "Edge"
if [[ "${VALIDATE_FOR:-}" == spcs-create && -z "$(envval SPCS_BASE)" ]]; then
  warn "SPCS_BASE is unset (deploy-spcs.sh --create prints the ingress URL and saves it)"
else
  need SPCS_BASE
fi
need SPCS_PAT
need ALLOWED_ORIGIN
origin="$(envval ALLOWED_ORIGIN)"
IFS=',' read -ra origins <<<"$origin"
for o in "${origins[@]}"; do
  o="${o// /}"; [[ -z "$o" ]] && continue
  [[ "$o" =~ ^https://[^/]+$ ]] && ok "ALLOWED_ORIGIN entry $o" || fail "ALLOWED_ORIGIN entry '$o' must be a bare https origin"
done
if [[ "$net" == "privatelink" || "$net" == "hybrid" ]]; then
  vpc="$(envval SPCS_VPC_SERVICE_ID)"
  if [[ -z "$vpc" || "$vpc" == REPLACE_* ]]; then fail "SPCS_VPC_SERVICE_ID must be a real Workers VPC service id for NETWORK_MODE=$net"; else ok "SPCS_VPC_SERVICE_ID"; fi
fi
minlen EDGE_SESSION_SECRET 32
[[ -z "$(envval EDGE_SESSION_SECRET)" ]] && warn "EDGE_SESSION_SECRET is unset (set-edge-secrets.sh generates it)"
es="$(envval TABLEAU_EDGE_SESSION)"
case "${es:-optional}" in
  optional) ok "TABLEAU_EDGE_SESSION=optional" ;;
  required) ok "TABLEAU_EDGE_SESSION=required" ;;
  *) fail "TABLEAU_EDGE_SESSION=$es (expected optional|required)" ;;
esac
ff="$(envval TABLEAU_FRAME_ANCESTORS)"
[[ -z "$ff" || "$ff" =~ ^https://[^[:space:]\;]+( https://[^[:space:]\;]+)*$ ]] && ok "TABLEAU_FRAME_ANCESTORS" || fail "TABLEAU_FRAME_ANCESTORS must be space-separated https origins"

echo "Auth ($mode)"
case "$mode" in
  local-pat|pat)
    need TABLEAU_SHARED_SECRET; minlen TABLEAU_SHARED_SECRET 32 ;;
  keypair-service)
    need TABLEAU_SHARED_SECRET; minlen TABLEAU_SHARED_SECRET 32
    need SNOWFLAKE_USER
    if [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]]; then
      ok "SNOWFLAKE_PRIVATE_KEY"
    else
      fail "SNOWFLAKE_PRIVATE_KEY (or SNOWFLAKE_PRIVATE_KEY_FILE) is missing"
    fi
    [[ "$(envval TABLEAU_ALLOW_KEYPAIR)" == "1" ]] && ok "TABLEAU_ALLOW_KEYPAIR=1" || fail "TABLEAU_ALLOW_KEYPAIR=1 is required for keypair-service" ;;
  snowflake-oauth)
    if [[ "${VALIDATE_FOR:-}" == e2e-stack && -z "$(envval OAUTH_CLIENT_ID)" ]]; then
      warn "OAUTH_CLIENT_ID is unset (e2e-stack.sh creates the run's integration and fills it)"
    else
      need OAUTH_CLIENT_ID
    fi
    need OAUTH_REDIRECT_URI
    if [[ -n "$(envval OAUTH_CLIENT_SECRET)" ]]; then ok "OAUTH_CLIENT_SECRET (takes precedence over OAUTH_CLIENT_PRIVATE_KEY)"
    elif [[ -n "$(envval OAUTH_CLIENT_PRIVATE_KEY)" || -n "$(envval OAUTH_CLIENT_PRIVATE_KEY_FILE)" ]]; then ok "OAUTH_CLIENT_PRIVATE_KEY"
    elif [[ "${VALIDATE_FOR:-}" == e2e-stack ]]; then warn "OAUTH_CLIENT_PRIVATE_KEY is unset (e2e-stack.sh generates the run's client key)"
    else fail "OAUTH_CLIENT_PRIVATE_KEY (or OAUTH_CLIENT_PRIVATE_KEY_FILE) is missing"; fi ;;
  external-oauth)
    need EXTERNAL_OAUTH_ISSUER; need EXTERNAL_OAUTH_CLIENT_ID; need EXTERNAL_OAUTH_AUDIENCE; need OAUTH_REDIRECT_URI ;;
esac
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == "1" && ( "$mode" == "local-pat" || "$mode" == "pat" ) ]] \
  && warn "ALLOW_INSECURE_AUTH_MODE=1 (dev only; the server refuses it in production)"
[[ "$(envval TABLEAU_ALLOW_LOCALHOST_ORIGIN)" == "1" ]] && warn "TABLEAU_ALLOW_LOCALHOST_ORIGIN=1 (dev only)"

if (( LIVE )); then
  echo "Live"
  edge="$(envval TABLEAU_EDGE_URL)"
  if [[ -z "$edge" ]]; then fail "TABLEAU_EDGE_URL is required for --live"
  else
    code="$(curl -sS -o /dev/null -w '%{http_code}' "${edge%/}/healthz" || true)"
    [[ "$code" == "200" ]] && ok "edge /healthz $code" || fail "edge /healthz $code"
  fi
  if command -v snow >/dev/null; then
    source "${REPO_ROOT}/scripts/lib/snow.sh"
    source "${REPO_ROOT}/scripts/lib/live-checks.sh"
    svc="${SERVICE:-AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU}"
    live_snowflake_checks AGENTS_TABLEAU_USER "$(envval DEFAULT_AGENT_FQN)" AGENTS_TABLEAU_SVC "$svc"
    st="$(snow_sql -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
    if grep -q READY <<<"$st"; then ok "service $svc READY"
    elif [[ -z "$st" ]]; then fail "service $svc status unreadable (snow connection${CONN:+ $CONN}, role grants?)"
    else fail "service $svc not READY"; fi
  else
    warn "snow not installed; Snowflake checks skipped"
  fi
fi

echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
