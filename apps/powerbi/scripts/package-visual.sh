#!/usr/bin/env bash
# Build packages/powerbi and package it into dist/snowflakeAgents.pbiviz with deploy-time config.
# Reads POWERBI_EDGE_URL, POWERBI_AUTH_MODE, POWERBI_AAD_RESOURCE_URI, POWERBI_SHARED_SECRET from the
# environment first, then from apps/powerbi/.env. Pass --skip-build to reuse dist/visual.js.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/powerbi/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
BUILD=1
for a in "$@"; do
  case "$a" in
    --skip-build) BUILD=0 ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 1 ;;
  esac
done
pick() { # pick KEY: env var wins, else .env when present
  local cur="${!1:-}"
  if [[ -n "$cur" ]]; then printf '%s' "$cur"; elif [[ -f "$ENV_FILE" ]]; then envval "$1"; fi
}
POWERBI_EDGE_URL="$(pick POWERBI_EDGE_URL)"
POWERBI_AUTH_MODE="$(pick POWERBI_AUTH_MODE)"
POWERBI_VISUAL_AUTH_MODE="$(pick POWERBI_VISUAL_AUTH_MODE)"
POWERBI_AAD_RESOURCE_URI="$(pick POWERBI_AAD_RESOURCE_URI)"
POWERBI_SHARED_SECRET="$(pick POWERBI_SHARED_SECRET)"
[[ -n "$POWERBI_EDGE_URL" ]] || { echo "POWERBI_EDGE_URL is not set" >&2; exit 1; }
# The server's POWERBI_AUTH_MODE (entra-sso|pat|local-pat) differs from the visual's (entra-sso|shared-secret).
# POWERBI_VISUAL_AUTH_MODE=gateway overrides the mapping (device-code sign-in through the edge; no secret in the bundle).
if [[ "$POWERBI_VISUAL_AUTH_MODE" == "gateway" ]]; then POWERBI_AUTH_MODE=gateway; fi
case "${POWERBI_AUTH_MODE:-entra-sso}" in
  gateway) POWERBI_SHARED_SECRET=""; POWERBI_AAD_RESOURCE_URI="" ;;
  entra-sso|shared-secret) ;;
  pat|local-pat) POWERBI_AUTH_MODE=shared-secret ;;
  *) echo "unsupported POWERBI_AUTH_MODE: $POWERBI_AUTH_MODE" >&2; exit 1 ;;
esac
if [[ "$POWERBI_AUTH_MODE" == "shared-secret" ]]; then
  echo "WARNING: shared-secret build embeds the secret in the .pbiviz; every report viewer can extract it." >&2
  [[ "${ALLOW_POWERBI_SHARED_SECRET_BUILD:-}" == "1" ]] || { echo "set ALLOW_POWERBI_SHARED_SECRET_BUILD=1 to build a shared-secret visual (trusted tenants only)" >&2; exit 1; }
fi
cd "$REPO_ROOT"
if (( BUILD )); then npm run build -w packages/powerbi; fi
POWERBI_EDGE_URL="$POWERBI_EDGE_URL" POWERBI_AUTH_MODE="$POWERBI_AUTH_MODE" \
  POWERBI_AAD_RESOURCE_URI="$POWERBI_AAD_RESOURCE_URI" POWERBI_SHARED_SECRET="$POWERBI_SHARED_SECRET" \
  npm run package -w packages/powerbi
