#!/usr/bin/env bash
# Read-only check of apps/powerbi/.env. Exits non-zero on any missing or inconsistent key.
#   bash apps/powerbi/scripts/validate-env.sh [--live] [-c <conn>]
# --live also asks Snowflake: the snow connection is the .env account, AGENTS_POWERBI_USER has USAGE on
# DEFAULT_AGENT_FQN and the service's endpoint role and no secret grants, and AGENTS_POWERBI_SVC has a user-level
# network policy. A missing SPCS_BASE is a warning (VALIDATE_FOR=spcs-create, set by deploy-spcs.sh --create, says
# that the ingress URL exists only once the service does); a malformed one fails.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/powerbi/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
LIVE=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done
ERRORS=0
ok() { echo "  ok    $*"; }
warn() { echo "  warn  $*"; }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
[[ -f "$ENV_FILE" ]] || { echo "no apps/powerbi/.env" >&2; exit 1; }
echo "Power BI env"
for k in SNOWFLAKE_ACCOUNT DEFAULT_AGENT_FQN POWERBI_AUTH_MODE POWERBI_EDGE_URL; do
  [[ -n "$(envval "$k")" ]] && ok "$k" || fail "$k missing"
done
base="$(envval SPCS_BASE)"
if [[ -z "$base" ]]; then
  if [[ "${VALIDATE_FOR:-}" == spcs-create ]]; then warn "SPCS_BASE is unset (deploy-spcs.sh --create writes it once the service is up)"
  # A warning, not a failure: a self-hosted Node edge keeps SPCS_BASE in its own env file.
  else warn "SPCS_BASE is unset: set-edge-secrets.sh skips it and the Worker has no upstream (deploy-spcs.sh --no-build --update-env writes it)"; fi
elif [[ "$base" =~ ^https://[^/?#]+$ ]]; then ok "SPCS_BASE is a bare https origin"
else fail "SPCS_BASE must be https://<ingress host> with no path"; fi
edge="$(envval POWERBI_EDGE_URL)"
if [[ -n "$edge" ]]; then
  [[ "$edge" =~ ^https://[^/?#]+$ ]] && ok "POWERBI_EDGE_URL is a bare https origin" || fail "POWERBI_EDGE_URL must be a bare https origin"
fi
mode="$(envval POWERBI_AUTH_MODE)"
case "$mode" in
  entra-sso)
    # A gateway-only stack (visual packaged with POWERBI_VISUAL_AUTH_MODE=gateway) never runs OBO or the AAD audience check.
    keys="AZURE_TENANT_ID OBO_CLIENT_ID OBO_CLIENT_SECRET SNOWFLAKE_SCOPE ENTRA_AUDIENCE_URI ENTRA_ALLOWED_CLIENT_IDS EDGE_SESSION_SECRET"
    [[ "$(envval POWERBI_VISUAL_AUTH_MODE)" == "gateway" ]] && keys="AZURE_TENANT_ID SNOWFLAKE_SCOPE EDGE_SESSION_SECRET"
    for k in $keys; do
      [[ -n "$(envval "$k")" ]] && ok "$k" || fail "$k missing (entra-sso)"
    done ;;
  pat|local-pat)
    [[ -n "$(envval SNOWFLAKE_PAT)" ]] && ok SNOWFLAKE_PAT || fail "SNOWFLAKE_PAT missing ($mode)"
    [[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == "1" ]] && ok "ALLOW_INSECURE_AUTH_MODE=1" || fail "$mode needs ALLOW_INSECURE_AUTH_MODE=1 outside production"
    ;;
  "") ;;
  *) fail "POWERBI_AUTH_MODE must be entra-sso, pat or local-pat (got $mode)" ;;
esac
if [[ "$(envval POWERBI_VISUAL_AUTH_MODE)" == "gateway" && "$(envval POWERBI_GATEWAY)" != "1" ]]; then
  fail "POWERBI_VISUAL_AUTH_MODE=gateway needs POWERBI_GATEWAY=1"
fi
if [[ "$(envval POWERBI_GATEWAY)" == "1" ]]; then
  for k in GATEWAY_CLIENT_ID AZURE_TENANT_ID SNOWFLAKE_SCOPE EDGE_SESSION_SECRET; do
    [[ -n "$(envval "$k")" ]] && ok "$k (gateway)" || fail "$k missing (POWERBI_GATEWAY=1)"
  done
fi
secret="$(envval POWERBI_SHARED_SECRET)"
if [[ -n "$secret" ]]; then
  [[ ${#secret} -ge 32 ]] && ok "POWERBI_SHARED_SECRET length" || fail "POWERBI_SHARED_SECRET must be at least 32 characters"
fi
nm="$(envval NETWORK_MODE)"
if [[ "$nm" == "privatelink" ]]; then
  [[ -n "$(envval SPCS_VPC_SERVICE_ID)" ]] && ok SPCS_VPC_SERVICE_ID || fail "SPCS_VPC_SERVICE_ID missing (privatelink)"
fi
if (( LIVE )); then
  echo "Snowflake (--live)"
  # snow_sql: -c, else SNOWFLAKE_CONNECTION from the .env, else the snow default connection.
  source "${REPO_ROOT}/scripts/lib/snow.sh"
  # shellcheck source=../../../scripts/lib/live-checks.sh
  source "${REPO_ROOT}/scripts/lib/live-checks.sh"
  live_snowflake_checks AGENTS_POWERBI_USER "$(envval DEFAULT_AGENT_FQN)" AGENTS_POWERBI_SVC AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI
fi
[[ "$ERRORS" == 0 ]] || exit 1
echo "ok"
