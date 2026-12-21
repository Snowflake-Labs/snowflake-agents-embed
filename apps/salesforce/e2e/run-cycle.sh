#!/usr/bin/env bash
# Deploy -> use -> (optional) teardown cycle for one Salesforce auth mode.
#   bash apps/salesforce/e2e/run-cycle.sh <mode> [--run ID] [--teardown] [--yes] [--shared-org] [-c <conn>] [--dry-run]
#
# Modes: external-oauth | keypair-service | pat. Steps: deploy-spcs -> deploy-edge -> deploy-sfdc -> smoke-test ->
# Playwright live project -> teardown (only with --teardown, from a trap). Every step runs against the run-scoped
# overlay apps/salesforce/.env.e2e.<mode>[-<run>] and the names from scripts/lib/e2e-names.sh, never the shared
# install: the overlay's EDGE_WORKER_NAME must be the run Worker and its SPCS_BASE must differ from .env.
# deploy-sfdc repoints the org's Snowflake_Agents_Config at the run edge, so the overlay's SF_ORG_ALIAS must differ
# from .env (use a scratch org) unless --shared-org. Needs --yes (without it, it prints the plan and exits).
# Never prints a secret.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/preflight.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/apps/salesforce/scripts/lib/e2e-names.sh"

MODE=""; RUN_ID=""; TEARDOWN=0; YES=0; DRY=0; SHARED_ORG=0; CONN_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    external-oauth|keypair-service|pat) MODE="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --teardown) TEARDOWN=1; shift ;;
    --yes) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --shared-org) SHARED_ORG=1; shift ;;
    -c|--connection) CONN_ARGS=(-c "${2:?}"); shift 2 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || die "usage: run-cycle.sh <external-oauth|keypair-service|pat> [--run ID] [--teardown] [--yes]"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"

SH="$ROOT/apps/salesforce/scripts"
RUN_ARGS=(); [[ -n "$RUN_ID" ]] && RUN_ARGS=(--run "$RUN_ID")
BASE_ENV="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
MODE_ARG="$MODE"; derive_e2e_names
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$WORKER" "$EXT_INT" "$E2E_KP_USER"
require_e2e_name "${SERVICE##*.}" "$EXT_INT" "$E2E_KP_USER"
[[ -z "$RUN_ID" ]] || require_e2e_name "$SECRET_SCHEMA" "$WORKER"

# The overlay must name the run stack, not the shared one. Values are compared, never printed.
[[ -f "$OUT_ENV" ]] || die "no overlay ${OUT_ENV#"$ROOT"/}. Copy apps/salesforce/.env to it and set EDGE_WORKER_NAME=$WORKER,
   SALESFORCE_EDGE_URL, SPCS_BASE (the run service's ingress) and SF_ORG_ALIAS (a scratch org). See apps/salesforce/e2e/README.md."
ov() { ENV_FILE="$OUT_ENV" envval "$1"; }
base() { [[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" envval "$1" || true; }
[[ "$(ov EDGE_WORKER_NAME)" == "$WORKER" ]] || die "overlay EDGE_WORKER_NAME must be $WORKER"
[[ -n "$(ov SPCS_BASE)" && "$(ov SPCS_BASE)" != "$(base SPCS_BASE)" ]] \
  || die "overlay SPCS_BASE is empty or equals the shared install's; set it to ${SERVICE##*.}'s ingress URL"
[[ -n "$(ov SALESFORCE_EDGE_URL)" && "$(ov SALESFORCE_EDGE_URL)" != "$(base SALESFORCE_EDGE_URL)" ]] \
  || die "overlay SALESFORCE_EDGE_URL is empty or equals the shared install's; set it to the $WORKER URL"
if [[ "$SHARED_ORG" == 0 && "$(ov SF_ORG_ALIAS)" == "$(base SF_ORG_ALIAS)" ]]; then
  die "overlay SF_ORG_ALIAS equals .env's: deploy-sfdc would repoint that org at the run edge. Use a scratch org, or pass --shared-org"
fi
STACK=(env ENV_FILE="$OUT_ENV" SERVICE="$SERVICE" SECRET_SCHEMA="$SECRET_SCHEMA")

cat <<PLAN
mode $MODE${RUN_ID:+, run $RUN_ID}  (overlay ${OUT_ENV#"$ROOT"/})
  service $SERVICE, secrets $SECRET_SCHEMA, Worker $WORKER, org $(ov SF_ORG_ALIAS)
  1 deploy-spcs.sh                   (ALTER; create it first with deploy-spcs.sh --create against the overlay)
  2 deploy-edge.sh
  3 deploy-sfdc.sh
  4 smoke-test.sh
  5 playwright --project=live        (E2E_AUTH_MODE=$MODE, read-only prompts)
  6 teardown.sh $MODE down$([[ $TEARDOWN == 1 ]] || echo '   (skipped: pass --teardown)')
PLAN
[[ "$DRY" == 1 ]] && exit 0
# Every cycle builds the server image: stop before the stack is created when Docker is down.
require_docker
[[ "$YES" == 1 ]] || die "this creates live resources; review the plan, then re-run with --yes"

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ "$TEARDOWN" == 1 ]]; then
    step "teardown"
    bash "$SH/teardown.sh" "$MODE" down ${RUN_ARGS[@]+"${RUN_ARGS[@]}"} --yes ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "teardown failed; re-run it"; rc=1; }
    bash "$SH/teardown.sh" "$MODE" plan ${RUN_ARGS[@]+"${RUN_ARGS[@]}"} --verify ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "objects remain after teardown"; rc=1; }
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

step "deploy SPCS"; "${STACK[@]}" bash "$SH/deploy-spcs.sh" ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "deploy-spcs failed"
step "deploy edge"; "${STACK[@]}" bash "$SH/deploy-edge.sh" || die "deploy-edge failed"
step "deploy Salesforce"; "${STACK[@]}" bash "$SH/deploy-sfdc.sh" || die "deploy-sfdc failed"
step "smoke"; "${STACK[@]}" bash "$SH/smoke-test.sh" || die "smoke test failed"
step "use (Playwright)"
(cd "$ROOT" && E2E_AUTH_MODE="$MODE" E2E_OVERLAY="${MODE}${RUN_ID:+-$RUN_ID}" npx playwright test --config apps/salesforce/e2e/playwright.config.ts --project=live) || die "e2e failed"
info "cycle passed"
