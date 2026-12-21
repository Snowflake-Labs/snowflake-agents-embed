#!/usr/bin/env bash
# Push edge secrets from apps/powerbi/.env to the Cloudflare Worker (values are piped, never echoed).
# Dies if the Worker is missing unless --create. Generates EDGE_SESSION_SECRET if absent (written to .env).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/powerbi/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/env-write.sh"
CREATE=0; ENVNAME=()
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --privatelink) ENVNAME=(--env privatelink) ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 1 ;;
  esac
done
[[ -f "$ENV_FILE" ]] || { echo "no apps/powerbi/.env" >&2; exit 1; }
cd "$ROOT/packages/powerbi-edge"
if (( ! CREATE )); then
  npx wrangler versions list ${ENVNAME[@]+"${ENVNAME[@]}"} >/dev/null 2>&1 \
    || { echo "Worker not found; deploy it first or pass --create" >&2; exit 1; }
fi
if [[ -z "$(envval EDGE_SESSION_SECRET)" ]]; then
  # Generated once and persisted (mktemp + mv, mode 0600) so re-runs do not invalidate live edge sessions.
  ENV_SET_VAL="$(openssl rand -base64 48 | tr -d '\n')" env_set "$ENV_FILE" EDGE_SESSION_SECRET \
    || { echo "could not write EDGE_SESSION_SECRET to $ENV_FILE" >&2; exit 1; }
  echo "generated EDGE_SESSION_SECRET in apps/powerbi/.env"
fi
put() {
  local v; v="$(envval "$1")"
  [[ -n "$v" ]] || { echo "skip $1 (empty)"; return 0; }
  printf '%s' "$v" | npx wrangler secret put "$1" ${ENVNAME[@]+"${ENVNAME[@]}"} >/dev/null
  echo "set $1"
}
for k in SPCS_BASE SPCS_PAT EDGE_SESSION_SECRET AZURE_TENANT_ID OBO_CLIENT_ID OBO_CLIENT_SECRET \
         SNOWFLAKE_SCOPE ENTRA_AUDIENCE_URI ENTRA_ALLOWED_CLIENT_IDS ENTRA_REQUIRED_SCOPE POWERBI_SHARED_SECRET POWERBI_GATEWAY GATEWAY_CLIENT_ID; do
  put "$k"
done
