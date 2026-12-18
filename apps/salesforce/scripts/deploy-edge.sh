#!/usr/bin/env bash
# Deploy the Salesforce edge Worker per NETWORK_MODE (public|hybrid|privatelink). No SPA is built here.
#   deploy-edge.sh [--create] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/salesforce-edge"
CREATE=0; MODE="$(envval NETWORK_MODE)"; MODE="${MODE:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --public|--hybrid|--privatelink) MODE="${a#--}" ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$MODE" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$MODE (expected public|hybrid|privatelink)" ;; esac
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-salesforce}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"
if [[ "$MODE" != public ]]; then
  VPC="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -n "$VPC" && "$VPC" != REPLACE_* ]] || die "SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=$MODE"
fi
require_node_modules "$ROOT"
cd "$EDGE_DIR"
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
