#!/usr/bin/env bash
# Push edge secrets to the Worker. Dies if the Worker is missing unless --create. Never echoes values.
#   set-edge-secrets.sh [--create] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/web-sdk-edge"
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
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-web-sdk}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
# Generates a missing secret into .env (never printed) so the edge and fill-secrets.sh read the same value.
gen_secret() {
  local key="$1"
  [[ -z "$(envval "$key")" ]] || return 0
  grep -vE "^[[:space:]]*${key}[[:space:]]*=[[:space:]]*\$" "$ENV_FILE" > "$tmp" || true
  printf '\n%s=%s\n' "$key" "$(openssl rand -base64 48 | tr -d '\n')" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  echo "  generated $key and saved it to $ENV_FILE"
}
MODE="$(envval WEB_SDK_AUTH_MODE)"
case "$MODE" in embedder-jwt|oidc|pat|keypair-service) ;; *) die "WEB_SDK_AUTH_MODE=${MODE:-<empty>} (expected embedder-jwt, oidc, pat or keypair-service)" ;; esac
gen_secret EDGE_SESSION_SECRET
SERVICE_MODE=0
if [[ "$MODE" == pat || "$MODE" == keypair-service ]]; then
  SERVICE_MODE=1
  gen_secret WEB_SDK_SHARED_SECRET
  echo "  note  run fill-secrets.sh --apply --restart so the server reads the same WEB_SDK_SHARED_SECRET"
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
put ALLOWED_EMBED_ORIGINS 1
put WEB_SDK_AUTH_MODE 1
put EDGE_SESSION_SECRET 1
put WEB_SDK_SHARED_SECRET "$SERVICE_MODE"
for k in WEB_SDK_JWT_ISSUER WEB_SDK_JWT_AUDIENCE WEB_SDK_JWT_PUBLIC_KEY WEB_SDK_JWT_JWKS_URL WEB_SDK_JWT_MAX_TTL_S \
         WEB_SDK_OIDC_ISSUER WEB_SDK_OIDC_AUDIENCE WEB_SDK_OIDC_JWKS_URL \
         WEB_SDK_TENANTS WEB_SDK_TENANT_CLAIM WEB_SDK_ALLOW_LOCALHOST_ORIGIN; do
  put "$k" 0
done
echo "ok"
