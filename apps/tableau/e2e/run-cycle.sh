#!/usr/bin/env bash
# Deploy -> use -> teardown cycle for one Tableau auth mode, on a throwaway run stack.
#   bash apps/tableau/e2e/run-cycle.sh <mode> [--run ID] [--keep] [--yes] [-c <conn>] [--dry-run]
#
# Modes: keypair-service | snowflake-oauth (external-oauth and pat once those two are green).
# Steps: e2e-stack up --run -> publish the run's workbook and safe-list its edge -> smoke-test ->
# run-e2e.sh cloud -> teardown (always, from a trap, unless --keep) -> teardown plan --verify.
# Creates live Snowflake, Cloudflare and Tableau Cloud objects, so it needs --yes (without it, it prints the
# plan and exits). --dry-run prints the steps only. Reads apps/tableau/.env and .env.test; never prints a secret.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/preflight.sh"
source "$ROOT/scripts/lib/guard.sh"

MODE=""; RUN_ID=""; KEEP=0; YES=0; DRY=0; CONN_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    keypair-service|snowflake-oauth|external-oauth|pat) MODE="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --yes) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -c|--connection) CONN_ARGS=(-c "${2:?}"); shift 2 ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || die "usage: run-cycle.sh <keypair-service|snowflake-oauth> [--run ID] [--keep] [--yes]"
[[ -n "$RUN_ID" ]] || RUN_ID="$(date +%m%d | tr -d '\n')$(LC_ALL=C tr -dc 'a-z' </dev/urandom | head -c1)"
require_run_id "$RUN_ID"

SH="$ROOT/apps/tableau/scripts"
OVERLAY_NAME="${MODE}-${RUN_ID}"
BASE_WB="${E2E_BASE_WORKBOOK:-Superstore-snowflake-agents}"

plan_text() {
  cat <<PLAN
run $RUN_ID, mode $MODE
  1 e2e-stack.sh $MODE up --run $RUN_ID --yes
  2 publish-e2e.sh $OVERLAY_NAME            (workbook ${BASE_WB}-${OVERLAY_NAME})
  3 site-extensions.py apply --yes          (safe-list the run's edge)
  4 smoke-test.sh against the run's edge
  5 run-e2e.sh cloud $MODE                  (E2E_OVERLAY=$OVERLAY_NAME)
  6 teardown.sh $MODE down --run $RUN_ID --yes --purge-overlays$([[ $KEEP == 1 ]] && echo '   (skipped: --keep)')
  7 teardown.sh $MODE plan --run $RUN_ID --verify
PLAN
}
plan_text
if [[ "$DRY" == 1 ]]; then exit 0; fi
# Every cycle builds the server image: stop before the stack is created when Docker is down.
require_docker
[[ "$YES" == 1 ]] || die "this creates live resources; review the plan, then re-run with --yes"

STARTED=0
CHILD=""
tree_pids() { local c; echo "$1"; for c in $(pgrep -P "$1" 2>/dev/null); do tree_pids "$c"; done; }
kill_tree() { local p; local pids; pids="$(tree_pids "$1")"; for p in $pids; do kill -TERM "$p" 2>/dev/null || true; done; sleep 3; for p in $pids; do kill -KILL "$p" 2>/dev/null || true; done; }
# Run a step as a waited background job so INT/TERM reach the trap at once (bash defers traps during a foreground child).
run_step() { "$@" & CHILD=$!; local rc=0; wait "$CHILD" || rc=$?; CHILD=""; return "$rc"; }
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  [[ -n "$CHILD" ]] && { kill_tree "$CHILD"; wait "$CHILD" 2>/dev/null || true; rc=130; }
  if [[ "$STARTED" == 1 && "$KEEP" == 0 ]]; then
    step "teardown run $RUN_ID"
    bash "$SH/teardown.sh" "$MODE" down --run "$RUN_ID" --yes --purge-overlays ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "teardown failed; re-run it"; rc=1; }
    bash "$SH/teardown.sh" "$MODE" plan --run "$RUN_ID" --verify ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "objects remain after teardown"; rc=1; }
  elif [[ "$KEEP" == 1 ]]; then
    info "kept run $RUN_ID; remove it with: bash apps/tableau/scripts/teardown.sh $MODE down --run $RUN_ID --yes --purge-overlays"
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

step "up"
STARTED=1
run_step bash "$SH/e2e-stack.sh" "$MODE" up --run "$RUN_ID" --yes ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "up failed"

OVERLAY="$ROOT/apps/tableau/.env.e2e.${OVERLAY_NAME}"
[[ -f "$OVERLAY" ]] || die "up did not write $OVERLAY"
EDGE="$(ENV_FILE="$OVERLAY" bash -c 'source "$1/scripts/lib/env.sh"; envval TABLEAU_EDGE_URL' _ "$ROOT")"

step "publish workbook"
run_step bash "$SH/publish-e2e.sh" "$OVERLAY_NAME" || die "publish failed"
step "safe-list the edge"
run_step python3 "$SH/site-extensions.py" apply --yes --edge "$EDGE" --env "$ROOT/apps/tableau/.env" || die "safe-list failed"

step "smoke"
TABLEAU_EDGE_URL="$EDGE" run_step bash "$SH/smoke-test.sh" || die "smoke test failed"

step "use (Playwright)"
E2E_FORCE_SIGNIN=1 E2E_OVERLAY="$OVERLAY_NAME" run_step bash "$ROOT/apps/tableau/e2e/run-e2e.sh" cloud "$MODE" || die "e2e failed"
info "cycle passed"
