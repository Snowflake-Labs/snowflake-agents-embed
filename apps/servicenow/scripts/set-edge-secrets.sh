#!/usr/bin/env bash
# Push edge secrets to the Worker. Dies if the Worker is missing unless --create. Never echoes values.
#   set-edge-secrets.sh [--create] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/servicenow-edge"
CREATE=0; ENVFLAG=(); net="$(envval NETWORK_MODE)"; net="${net:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --public|--hybrid|--privatelink) net="${a#--}" ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$net" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$net (expected public|hybrid|privatelink)" ;; esac
# deploy-edge.sh deploys hybrid and privatelink under the privatelink wrangler env; secrets must follow it.
[[ "$net" == public ]] || ENVFLAG=(--env privatelink)
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-servicenow}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

if [[ -z "$(envval EDGE_SESSION_SECRET)" ]]; then
  tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
  grep -vE '^[[:space:]]*EDGE_SESSION_SECRET[[:space:]]*=[[:space:]]*$' "$ENV_FILE" > "$tmp" || true
  printf '\nEDGE_SESSION_SECRET=%s\n' "$(openssl rand -base64 48 | tr -d '\n')" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  echo "  generated EDGE_SESSION_SECRET and saved it to $ENV_FILE"
fi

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
put ALLOWED_ORIGIN 1
put SERVICENOW_AUTH_MODE 1
put EDGE_SESSION_SECRET 1
put SERVICENOW_SHARED_SECRET 0
put SERVICENOW_JWT_PUBLIC_KEY 0
put SERVICENOW_JWT_ISSUER 0
put SERVICENOW_JWT_AUDIENCE 0
put SERVICENOW_FRAME_ANCESTORS 0
put SERVICENOW_ALLOW_LOCALHOST_ORIGIN 0
echo "ok"
