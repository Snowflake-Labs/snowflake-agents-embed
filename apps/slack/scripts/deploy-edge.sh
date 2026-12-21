#!/usr/bin/env bash
# Build the Slack SPA and deploy the edge Worker per NETWORK_MODE (public|hybrid|privatelink).
# wrangler.jsonc keeps its REPLACE_* placeholders; this renders a temp config with SLACK_KV_NAMESPACE_ID
# (and SPCS_VPC_SERVICE_ID outside public mode) and removes it on exit.
# The KV namespace (binding BOT_LINKS) is titled SLACK_BOT_LINKS. With SLACK_KV_NAMESPACE_ID unset, --create finds the
# namespace by that title or creates it, and saves its id to .env (env_set). A set id is checked against the
# account's namespaces by id (a warning when the token cannot list them) and never replaced.
#   bash apps/slack/scripts/deploy-edge.sh [--create] [--no-build] [--public|--privatelink]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "$ROOT/scripts/lib/env-write.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/slack-edge"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"
CREATE=0; BUILD=1; MODE="$(envval NETWORK_MODE)"; MODE="${MODE:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --no-build) BUILD=0 ;;
    --public) MODE=public ;;
    --privatelink) MODE=privatelink ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$MODE" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$MODE (expected public|hybrid|privatelink)" ;; esac
edge="$(envval EDGE_PUBLIC_URL)"
if [[ -n "$edge" ]]; then host="${edge#https://}"; reject_pages_dev_host "${host%%/*}"; fi
KV_TITLE="SLACK_BOT_LINKS"
KV="$(envval SLACK_KV_NAMESPACE_ID)"
[[ "$KV" != REPLACE_* ]] || die "SLACK_KV_NAMESPACE_ID is a placeholder; clear it and re-run with --create (finds or creates ${KV_TITLE})"
[[ -n "$KV" || "$CREATE" == 1 ]] || die "SLACK_KV_NAMESPACE_ID is unset; re-run with --create to find or create the ${KV_TITLE} KV namespace"
[[ -z "$KV" || "$KV" =~ ^[0-9a-f]{32}$ ]] || die "SLACK_KV_NAMESPACE_ID is not a 32-hex namespace id"
VPC=""
if [[ "$MODE" != public ]]; then
  VPC="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -n "$VPC" && "$VPC" != REPLACE_* ]] || die "SPCS_VPC_SERVICE_ID is unset or a placeholder; required for NETWORK_MODE=$MODE"
fi
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-slack}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

# KV namespace: an empty list means the token cannot read KV (the deploy itself does not need it).
kv_list="$(cd "$EDGE_DIR" && npx wrangler kv namespace list 2>/dev/null)" || kv_list=""
if [[ -z "$KV" ]]; then
  KV="$(KV_TITLE="$KV_TITLE" python3 -c 'import json,os,sys
try: rows = json.loads(sys.stdin.read() or "[]")
except ValueError: rows = []
print(next((r["id"] for r in rows if r.get("title") == os.environ["KV_TITLE"]), ""))' <<<"$kv_list")"
  if [[ -n "$KV" ]]; then
    info "using the existing ${KV_TITLE} KV namespace ${KV}"
  else
    step "Creating KV namespace ${KV_TITLE}"
    kv_out="$(cd "$EDGE_DIR" && npx wrangler kv namespace create "$KV_TITLE" --update-config=false </dev/null 2>&1)" \
      || die "wrangler kv namespace create ${KV_TITLE} failed"
    KV="$(grep -oE '[0-9a-f]{32}' <<<"$kv_out" | head -1 || true)"
  fi
  [[ "$KV" =~ ^[0-9a-f]{32}$ ]] || die "could not read the ${KV_TITLE} namespace id from wrangler"
  ENV_SET_VAL="$KV" env_set "$ENV_FILE" SLACK_KV_NAMESPACE_ID
  info "saved SLACK_KV_NAMESPACE_ID to $ENV_FILE"
elif [[ -z "$kv_list" ]]; then
  warn "could not list KV namespaces (token lacks Workers KV Storage: Read?); SLACK_KV_NAMESPACE_ID not verified"
elif ! grep -q -- "\"${KV}\"" <<<"$kv_list"; then
  die "SLACK_KV_NAMESPACE_ID is not a KV namespace on this Cloudflare account (npx wrangler whoami); clear it and re-run with --create"
fi

if (( BUILD )); then
  require_node_modules "$ROOT"
  AUTH_MODE="$(envval SLACK_AUTH_MODE)"
  (cd "$ROOT" && VITE_SLACK_AUTH_MODE="$AUTH_MODE" npm run build:slack)
fi

cd "$EDGE_DIR"
CFG="wrangler.deploy.tmp.json"
trap 'rm -f "$EDGE_DIR/$CFG"' EXIT
python3 - "$KV" "$VPC" >"$CFG" <<'PY'
import json, re, sys
kv, vpc = sys.argv[1], sys.argv[2]
txt = re.sub(r'^\s*//.*$', '', open('wrangler.jsonc').read(), flags=re.M)
cfg = json.loads(txt)
for scope in (cfg, cfg['env']['privatelink']):
    for ns in scope.get('kv_namespaces', []):
        if ns.get('binding') == 'BOT_LINKS':
            ns['id'] = kv
if vpc:
    cfg['env']['privatelink']['vpc_services'][0]['service_id'] = vpc
json.dump(cfg, sys.stdout, indent=2)
PY
if [[ "$MODE" == public ]]; then
  npx wrangler deploy --name "$WORKER" --config "$CFG"
else
  # hybrid and privatelink both reach the private ingress via the Workers VPC binding.
  npx wrangler deploy --name "$WORKER" --env privatelink --config "$CFG"
fi
echo "ok"
