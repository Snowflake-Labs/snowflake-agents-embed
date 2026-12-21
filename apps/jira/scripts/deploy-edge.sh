#!/usr/bin/env bash
# Deploy the Jira edge Worker per NETWORK_MODE (public|hybrid|privatelink). No SPA is built here: it ships inside the
# Forge app (deploy-forge.sh). wrangler.jsonc keeps its REPLACE_* placeholder; outside public mode this renders a temp
# config with SPCS_VPC_SERVICE_ID and removes it on exit.
#   deploy-edge.sh [--create] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/jira-edge"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/jira/.env.example)"
CREATE=0; MODE="$(envval NETWORK_MODE)"; MODE="${MODE:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --public|--hybrid|--privatelink) MODE="${a#--}" ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$MODE" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$MODE (expected public|hybrid|privatelink)" ;; esac
edge="$(envval JIRA_EDGE_URL)"
if [[ -n "$edge" ]]; then host="${edge#https://}"; reject_pages_dev_host "${host%%/*}"; fi
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-jira}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"
VPC=""
if [[ "$MODE" != public ]]; then
  VPC="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -n "$VPC" && "$VPC" != REPLACE_* ]] || die "SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=$MODE"
fi
require_node_modules "$ROOT"
cd "$EDGE_DIR"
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
