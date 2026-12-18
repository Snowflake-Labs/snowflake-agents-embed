#!/usr/bin/env bash
# Read-only check of apps/powerbi/.env. Exits non-zero on any missing or inconsistent key.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/powerbi/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
ERRORS=0
ok() { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
[[ -f "$ENV_FILE" ]] || { echo "no apps/powerbi/.env" >&2; exit 1; }
echo "Power BI env"
for k in SNOWFLAKE_ACCOUNT DEFAULT_AGENT_FQN POWERBI_AUTH_MODE POWERBI_EDGE_URL; do
  [[ -n "$(envval "$k")" ]] && ok "$k" || fail "$k missing"
done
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
[[ "$ERRORS" == 0 ]] || exit 1
echo "ok"
