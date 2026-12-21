#!/usr/bin/env bash
# Deploy -> use -> teardown cycle for one Sigma auth mode, on a throwaway SPCS run stack.
#   bash apps/sigma/e2e/run-cycle.sh <mode> [--run ID] [--keep] [--yes] [-c <conn>] [--dry-run]
#
# Modes: snowflake-oauth | external-oauth | keypair-service | pat. external-oauth needs the EXTERNAL_OAUTH_*
# keys (Entra) in apps/sigma/.env and reuses the issuer's existing integration when one claims it.
# Steps: e2e-stack up --run (SPCS service, redeploying the stable Worker that the persistent Sigma workbook's
# plugin points at: EDGE_WORKER_NAME in apps/sigma/.env, default agents-embed-sigma) -> smoke-test ->
# run-e2e.sh live -> teardown (always, from a trap, unless --keep) of the throwaway Snowflake objects only
# (--keep-worker) -> verify -> restore the stable Worker from apps/sigma/.env (secrets, then a redeploy, because
# the run baked its auth mode into the plugin bundle). pat needs SNOWFLAKE_PAT in apps/sigma/.env.
# The workbook is persistent and never published here. Its controls are viewing-session state that Sigma does
# not save, so each test's page load starts from the saved defaults; nothing needs resetting afterwards.
# Needs a saved Sigma session (bash apps/sigma/e2e/save-session.sh); live specs skip, not fail, without one.
# Creates live Snowflake and Cloudflare objects, so it needs --yes (without it, it prints the plan and
# exits). --dry-run prints the steps only. Reads apps/sigma/.env and .env.test; never prints a secret.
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
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || die "usage: run-cycle.sh <snowflake-oauth|external-oauth|keypair-service|pat> [--run ID] [--keep] [--yes]"
[[ -n "$RUN_ID" ]] || RUN_ID="$(date +%m%d | tr -d '\n')$(LC_ALL=C tr -dc 'a-z' </dev/urandom | head -c1)"
require_run_id "$RUN_ID"

SH="$ROOT/apps/sigma/scripts"
OVERLAY_NAME="${MODE}-${RUN_ID}"
BASE_ENV="$ROOT/apps/sigma/.env"
base_val() { ENV_FILE="$BASE_ENV" bash -c 'source "$1/scripts/lib/env.sh"; envval "$2"' _ "$ROOT" "$1" 2>/dev/null || true; }
STABLE_WORKER="$(base_val EDGE_WORKER_NAME)"; STABLE_WORKER="${STABLE_WORKER:-agents-embed-sigma}"
export E2E_EDGE_WORKER="$STABLE_WORKER"

plan_text() {
  cat <<PLAN
run $RUN_ID, mode $MODE
  1 e2e-stack.sh $MODE up --run $RUN_ID --yes   (Worker $STABLE_WORKER)
  2 smoke-test.sh against the run's edge
  3 run-e2e.sh live $MODE                       (E2E_OVERLAY=$OVERLAY_NAME)
  4 teardown.sh $MODE down --run $RUN_ID --yes --keep-worker --purge-overlays$([[ $KEEP == 1 ]] && echo '   (skipped: --keep)')
  5 teardown.sh $MODE plan --run $RUN_ID --verify
  6 restore Worker $STABLE_WORKER from apps/sigma/.env (set-edge-secrets.sh, deploy-edge.sh)$([[ $KEEP == 1 ]] && echo '   (skipped: --keep)')
PLAN
}
plan_text
if [[ "$DRY" == 1 ]]; then exit 0; fi
# Every cycle builds the server image: stop before the stack is created when Docker is down.
require_docker
NEEDS=()
case "$MODE" in
  external-oauth) NEEDS=(EXTERNAL_OAUTH_ISSUER EXTERNAL_OAUTH_CLIENT_ID EXTERNAL_OAUTH_AUDIENCE) ;;
  pat) NEEDS=(SNOWFLAKE_PAT) ;;
esac
for k in ${NEEDS[@]+"${NEEDS[@]}"}; do
  [[ -n "$(base_val "$k")" ]] || die "$MODE needs $k in apps/sigma/.env"
done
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
    bash "$SH/teardown.sh" "$MODE" down --run "$RUN_ID" --yes --keep-worker --purge-overlays ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "teardown failed; re-run it"; rc=1; }
    bash "$SH/teardown.sh" "$MODE" plan --run "$RUN_ID" --verify --keep-worker ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "objects remain after teardown"; rc=1; }
    step "restore Worker $STABLE_WORKER from apps/sigma/.env"
    { ENV_FILE="$BASE_ENV" bash "$SH/set-edge-secrets.sh" && ENV_FILE="$BASE_ENV" bash "$SH/deploy-edge.sh"; } \
      || { warn "restore failed; re-run: bash apps/sigma/scripts/set-edge-secrets.sh && bash apps/sigma/scripts/deploy-edge.sh"; rc=1; }
  elif [[ "$KEEP" == 1 ]]; then
    info "kept run $RUN_ID; remove it with: bash apps/sigma/scripts/teardown.sh $MODE down --run $RUN_ID --yes --keep-worker --purge-overlays"
    info "then restore the Worker: bash apps/sigma/scripts/set-edge-secrets.sh && bash apps/sigma/scripts/deploy-edge.sh"
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

step "up"
STARTED=1
run_step bash "$SH/e2e-stack.sh" "$MODE" up --run "$RUN_ID" --yes ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "up failed"

OVERLAY="$ROOT/apps/sigma/.env.e2e.${OVERLAY_NAME}"
[[ -f "$OVERLAY" ]] || die "up did not write $OVERLAY"
WORKER="$(ENV_FILE="$OVERLAY" bash -c 'source "$1/scripts/lib/env.sh"; envval EDGE_WORKER_NAME' _ "$ROOT")"
[[ "$WORKER" == "$STABLE_WORKER" ]] || die "run edge is Worker '$WORKER', not $STABLE_WORKER; the workbook's plugin would not reach it"
EDGE="$(ENV_FILE="$OVERLAY" bash -c 'source "$1/scripts/lib/env.sh"; envval SIGMA_EDGE_URL' _ "$ROOT")"

step "smoke"
SIGMA_EDGE_URL="$EDGE" run_step bash "$SH/smoke-test.sh" || die "smoke test failed"

step "use (Playwright)"
E2E_OVERLAY="$OVERLAY_NAME" run_step bash "$ROOT/apps/sigma/e2e/run-e2e.sh" live "$MODE" || die "e2e failed"
info "cycle passed"
