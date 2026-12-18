#!/usr/bin/env bash
# Build the /embed/ SPA, assemble it into the edge assets and deploy the SAP edge Worker per NETWORK_MODE
# (public|hybrid|privatelink). wrangler.jsonc keeps its REPLACE_* placeholder; outside public mode this renders a temp
# config with SPCS_VPC_SERVICE_ID and removes it on exit.
#   deploy-edge.sh [--create] [--no-build] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
#   --no-build  reuse an existing packages/sap/dist (assemble still fails if it is missing)
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/sap-edge"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/sap/.env.example)"
CREATE=0; BUILD=1; MODE="$(envval NETWORK_MODE)"; MODE="${MODE:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --no-build) BUILD=0 ;;
    --public|--hybrid|--privatelink) MODE="${a#--}" ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$MODE" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$MODE (expected public|hybrid|privatelink)" ;; esac
edge="$(envval SAP_EDGE_URL)"
if [[ -n "$edge" ]]; then host="${edge#https://}"; reject_pages_dev_host "${host%%/*}"; fi
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-sap}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"
VPC=""
if [[ "$MODE" != public ]]; then
  VPC="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -n "$VPC" && "$VPC" != REPLACE_* ]] || die "SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=$MODE"
fi
require_node_modules "$ROOT"
if (( BUILD )); then
  (cd "$ROOT" && npm run build -w packages/sap >/dev/null) || die "SAP SPA build failed (npm run build -w packages/sap)"
fi
cd "$EDGE_DIR"
npm run assemble >/dev/null || die "assembling edge assets failed (output above)"
if [[ "$MODE" == public ]]; then
  npx wrangler deploy --name "$WORKER"
else
  CFG="wrangler.deploy.tmp.json"
  trap 'rm -f "$EDGE_DIR/$CFG"' EXIT
  python3 - "$VPC" >"$CFG" <<'PY'
import json, re, sys
txt = re.sub(r'^\s*//.*$', '', open('wrangler.jsonc').read(), flags=re.M)
cfg = json.loads(txt)
cfg['env']['privatelink']['vpc_services'][0]['service_id'] = sys.argv[1]
json.dump(cfg, sys.stdout, indent=2)
PY
  grep -q REPLACE_ "$CFG" && die "unrendered placeholder left in $CFG"
  # hybrid and privatelink both reach the private ingress via the Workers VPC binding.
  npx wrangler deploy --name "$WORKER" --env privatelink --config "$CFG"
fi
echo "ok"
