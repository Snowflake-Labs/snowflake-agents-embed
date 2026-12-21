#!/usr/bin/env bash
# Build the tab and deploy the Tableau edge Worker per NETWORK_MODE (public|hybrid|privatelink).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/tableau/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/tableau-edge"
CREATE=0; BUILD=1; MODE="$(envval NETWORK_MODE)"; MODE="${MODE:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --no-build) BUILD=0 ;;
    --public) MODE=public ;;
    --privatelink) MODE=privatelink ;;
    -h|--help) sed -n '2p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$MODE" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$MODE (expected public|hybrid|privatelink)" ;; esac
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-tableau}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"
if [[ "$MODE" != "public" ]]; then
  VPC="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -n "$VPC" && "$VPC" != REPLACE_* ]] || die "SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=$MODE"
fi
if (( BUILD )); then
  require_node_modules "$ROOT"
  AUTH_MODE="$(envval TABLEAU_AUTH_MODE)"
  (cd "$ROOT" && VITE_TABLEAU_AUTH_MODE="$AUTH_MODE" npm run build:tableau)
fi
cd "$EDGE_DIR"
if [[ "$MODE" == "public" ]]; then
  npx wrangler deploy --name "$WORKER"
else
  # hybrid and privatelink both reach the private ingress via the Workers VPC binding.
  tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
  python3 - "$VPC" >"$tmp" <<'PY'
import json,re,sys
txt=open('wrangler.jsonc').read()
txt=re.sub(r'^\s*//.*$','',txt,flags=re.M)
cfg=json.loads(txt)
cfg['env']['privatelink']['vpc_services'][0]['service_id']=sys.argv[1]
json.dump(cfg,sys.stdout)
PY
  cp "$tmp" wrangler.deploy.tmp.json
  trap 'rm -f "$tmp" wrangler.deploy.tmp.json' EXIT
  npx wrangler deploy --name "$WORKER" --env privatelink --config wrangler.deploy.tmp.json
fi
echo "ok"
