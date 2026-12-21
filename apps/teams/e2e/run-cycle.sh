#!/usr/bin/env bash
# Deploy -> use -> teardown cycle for the Teams integration, on a throwaway run stack.
#   bash apps/teams/e2e/run-cycle.sh [--run ID] [--keep] [--modes "worker node-edge local-pat local-oauth"] [--yes] [-c <conn>] [--dry-run]
#
# Steps: e2e-stack up -> smoke-test against the run's edge -> Playwright (edge, then tab/bot when present)
# -> teardown (always, from a trap, unless --keep) -> teardown plan --verify.
# Creates live Snowflake, Cloudflare and Entra objects, so it needs --yes (without it, it prints the plan and
# exits). --dry-run prints the steps only. Reads apps/teams/.env; never prints a secret.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/preflight.sh"
source "$ROOT/scripts/lib/guard.sh"

RUN_ID=""; MODES=""; KEEP=0; YES=0; DRY=0; CONN_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --modes) MODES="${2:?}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --yes) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -c|--connection) CONN_ARGS=(-c "${2:?}"); shift 2 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$RUN_ID" ]] || RUN_ID="$(date +%m%d | tr -d '\n')$(LC_ALL=C tr -dc 'a-z' </dev/urandom | head -c1)"
require_run_id "$RUN_ID"
for m in $MODES; do [[ "$m" =~ ^(worker|node-edge|local-pat|local-oauth)$ ]] || die "unknown mode: $m"; done

SH="$ROOT/apps/teams/scripts"
PROJECTS=(edge); [[ -f "$ROOT/apps/teams/e2e/tab.spec.ts" ]] && PROJECTS+=(tab); [[ -f "$ROOT/apps/teams/e2e/bot.spec.ts" ]] && PROJECTS+=(bot)

plan_text() {
  cat <<PLAN
run $RUN_ID
  1 e2e-stack.sh $RUN_ID up --yes
  2 smoke-test.sh against the run's edge (ENV_FILE=apps/teams/.env.e2e.$RUN_ID)
  3 playwright projects: ${PROJECTS[*]}      (E2E_RUN=$RUN_ID)$([[ -n "$MODES" ]] && printf '\n  3b features project, per-run agent, modes: %s' "$MODES")
  4 teardown.sh $RUN_ID down --yes$([[ $KEEP == 1 ]] && echo '   (skipped: --keep)')
  5 teardown.sh $RUN_ID plan --verify
PLAN
}
plan_text
[[ "$DRY" == 1 ]] && exit 0
# Every cycle builds the server image: stop before the stack is created when Docker is down.
require_docker
[[ "$YES" == 1 ]] || die "this creates live resources; review the plan, then re-run with --yes"

STARTED=0; CHILD=""
tree_pids() { local c; echo "$1"; for c in $(pgrep -P "$1" 2>/dev/null); do tree_pids "$c"; done; }
kill_tree() { local p pids; pids="$(tree_pids "$1")"; for p in $pids; do kill -TERM "$p" 2>/dev/null || true; done; sleep 3; for p in $pids; do kill -KILL "$p" 2>/dev/null || true; done; }
run_step() { "$@" & CHILD=$!; local rc=0; wait "$CHILD" || rc=$?; CHILD=""; return "$rc"; }
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  [[ -n "$CHILD" ]] && { kill_tree "$CHILD"; wait "$CHILD" 2>/dev/null || true; rc=130; }
  if [[ "$STARTED" == 1 && "$KEEP" == 0 ]]; then
    step "teardown run $RUN_ID"
    bash "$SH/teardown.sh" "$RUN_ID" down --yes ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "teardown failed; re-run it"; rc=1; }
    bash "$SH/teardown.sh" "$RUN_ID" plan --verify ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || { warn "objects remain after teardown"; rc=1; }
  elif [[ "$KEEP" == 1 ]]; then
    info "kept run $RUN_ID; remove it with: bash apps/teams/scripts/teardown.sh $RUN_ID down --yes"
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

cd "$ROOT" || exit 1
step "up"
STARTED=1
run_step bash "$SH/e2e-stack.sh" "$RUN_ID" up --yes ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "up failed"
OVERLAY="$ROOT/apps/teams/.env.e2e.${RUN_ID}"
[[ -f "$OVERLAY" ]] || die "up did not write $OVERLAY"

step "smoke"
ENV_FILE="$OVERLAY" SERVICE="AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS_E2E_$(tr 'a-z' 'A-Z' <<<"$RUN_ID")" \
  run_step bash "$SH/smoke-test.sh" ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "smoke test failed"

for p in "${PROJECTS[@]}"; do
  step "use: playwright $p"
  E2E_RUN="$RUN_ID" run_step npx playwright test --config apps/teams/e2e/playwright.config.ts --project="$p" || die "e2e project $p failed"
done
fail=0
for m in $MODES; do
  step "features: $m"
  if [[ "$m" == node-edge ]]; then
    run_step npm run build -w packages/tab || die "tab build failed"
  fi
  (
    set -a
    # shellcheck disable=SC1090
    . "$OVERLAY"
    set +a
    export E2E_RUN="$RUN_ID" E2E_TEAMS_MODE="$m"
    [[ "$m" != node-edge ]] || { export SPCS_BASE="https://${SPCS_INGRESS_HOST}" SPCS_PAT="$SNOWFLAKE_PAT"; }
    npx playwright test --config apps/teams/e2e/playwright.config.ts --project=features
  ) &
  CHILD=$!; rc=0; wait "$CHILD" || rc=$?; CHILD=""
  [[ $rc == 0 ]] || { warn "features failed for mode $m"; fail=1; }
done
node "$ROOT/scripts/e2e/scorecard.mjs" || fail=1
[[ $fail == 0 ]] || die "one or more feature modes failed"
info "cycle passed"
