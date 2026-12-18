#!/usr/bin/env bash
# Build the SDK and the /embed/ SPA, assemble them into the edge assets, and deploy the web-sdk edge Worker
# per NETWORK_MODE (public|hybrid|privatelink).
#   deploy-edge.sh [--create] [--no-build] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
#   --no-build  reuse existing packages/web-sdk{,-client}/dist (assemble still fails if they are missing)
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/web-sdk-edge"
CREATE=0; BUILD=1; MODE="$(envval NETWORK_MODE)"; MODE="${MODE:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --no-build) BUILD=0 ;;
    --public|--hybrid|--privatelink) MODE="${a#--}" ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$MODE" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$MODE (expected public|hybrid|privatelink)" ;; esac
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-web-sdk}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"
if [[ "$MODE" != public ]]; then
  VPC="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -n "$VPC" && "$VPC" != REPLACE_* ]] || die "SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=$MODE"
fi
require_node_modules "$ROOT"
if (( BUILD )); then
  (cd "$ROOT" && npm run build -w packages/web-sdk-client >/dev/null) || die "web-sdk-client build failed (npm run build -w packages/web-sdk-client)"
  (cd "$ROOT" && npm run build -w packages/web-sdk >/dev/null) || die "web-sdk SPA build failed (npm run build -w packages/web-sdk)"
fi
cd "$EDGE_DIR"
npm run assemble >/dev/null || die "assembling edge assets failed (output above)"
if [[ "$MODE" == public ]]; then
  npx wrangler deploy --name "$WORKER"
else
  tmp="$(mktemp)"; trap 'rm -f "$tmp" wrangler.deploy.tmp.json' EXIT
  python3 - "$VPC" >"$tmp" <<'PY'
import json,re,sys
txt=re.sub(r'^\s*//.*$','',open('wrangler.jsonc').read(),flags=re.M)
cfg=json.loads(txt)
cfg['env']['privatelink']['vpc_services'][0]['service_id']=sys.argv[1]
json.dump(cfg,sys.stdout)
PY
  cp "$tmp" wrangler.deploy.tmp.json
  npx wrangler deploy --name "$WORKER" --env privatelink --config wrangler.deploy.tmp.json
fi
echo "ok"
