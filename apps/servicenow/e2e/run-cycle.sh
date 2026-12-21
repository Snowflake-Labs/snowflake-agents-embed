#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Deploy -> use -> (optional) teardown cycle for one ServiceNow auth mode against the PDI.
#   bash apps/servicenow/e2e/run-cycle.sh <mode> [--run ID] [--teardown] [--yes] [-c <conn>] [--dry-run]
#
# Modes: external-oauth | snowflake-oauth | keypair-service | pat. Steps: PDI wake check -> deploy-spcs --create ->
# deploy-edge --create -> set-edge-secrets --create -> setup-cert (external-oauth) -> deploy-sn --create --e2e-users ->
# smoke-test -> run-atf -> Playwright setup + live -> teardown (only with --teardown, from a trap). Every step runs
# against the run overlay apps/servicenow/.env.e2e.<mode>[-<run>] and the names from scripts/lib/e2e-names.sh, never
# the shared install: the overlay's EDGE_WORKER_NAME must be the run Worker and its SPCS_BASE must differ from .env.
# Live: touches Snowflake, Cloudflare and the ServiceNow instance. Needs --yes (without it, prints the plan and exits).
# Never prints a secret.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/preflight.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/guard.sh"
NAMES="$ROOT/apps/servicenow/scripts/lib/e2e-names.sh"
[[ -f "$NAMES" ]] || die "missing ${NAMES#"$ROOT"/} (derive_e2e_names)"
source "$NAMES"

MODE=""; RUN_ID=""; TEARDOWN=0; YES=0; DRY=0; CONN_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    external-oauth|snowflake-oauth|keypair-service|pat) MODE="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --teardown) TEARDOWN=1; shift ;;
    --yes) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -c|--connection) CONN_ARGS=(-c "${2:?}"); shift 2 ;;
    -h|--help) sed -n '4,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || die "usage: run-cycle.sh <external-oauth|snowflake-oauth|keypair-service|pat> [--run ID] [--teardown] [--yes]"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"

SH="$ROOT/apps/servicenow/scripts"
RUN_ARGS=(); [[ -n "$RUN_ID" ]] && RUN_ARGS=(--run "$RUN_ID")
BASE_ENV="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
TEST_ENV="$ROOT/apps/servicenow/.env.test"
MODE_ARG="$MODE"; derive_e2e_names
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$WORKER"

# The overlay must name the run stack, not the shared one. Values are compared, never printed.
[[ -f "$OUT_ENV" ]] || die "no overlay ${OUT_ENV#"$ROOT"/}. Copy apps/servicenow/.env to it and set EDGE_WORKER_NAME=$WORKER,
   SERVICENOW_EDGE_URL, SPCS_BASE (the run service's ingress) and SERVICENOW_AUTH_MODE=$MODE. See apps/servicenow/e2e/README.md."
ov() { ENV_FILE="$OUT_ENV" envval "$1"; }
base() { [[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" envval "$1" || true; }
[[ "$(ov EDGE_WORKER_NAME)" == "$WORKER" ]] || die "overlay EDGE_WORKER_NAME must be $WORKER"
[[ "$(ov SERVICENOW_AUTH_MODE)" == "$MODE" ]] || die "overlay SERVICENOW_AUTH_MODE must be $MODE"
[[ -n "$(ov SERVICENOW_EDGE_URL)" && "$(ov SERVICENOW_EDGE_URL)" != "$(base SERVICENOW_EDGE_URL)" ]] \
  || die "overlay SERVICENOW_EDGE_URL is empty or equals the shared install's; set it to the $WORKER URL"
INSTANCE="$(ov SERVICENOW_INSTANCE_URL)"; INSTANCE="${INSTANCE%/}"
[[ "$INSTANCE" =~ ^https://[a-z0-9-]+\.service-now\.com$ ]] || die "overlay SERVICENOW_INSTANCE_URL must be https://<instance>.service-now.com"
[[ -f "$TEST_ENV" ]] || die "no apps/servicenow/.env.test (SN_* e2e users, SN_OAUTH_CLIENT_*); copy .env.test.example"
STACK=(env ENV_FILE="$OUT_ENV" SERVICE="$SERVICE" SECRET_SCHEMA="$SECRET_SCHEMA")

cat <<PLAN
mode $MODE${RUN_ID:+, run $RUN_ID}  (overlay ${OUT_ENV#"$ROOT"/})
  service $SERVICE, secrets $SECRET_SCHEMA, Worker $WORKER, instance $INSTANCE
  0 PDI wake check                   (read-only GET; a hibernating PDI must be woken from developer.servicenow.com)
  1 deploy-spcs.sh --create
  2 deploy-edge.sh --create
  3 set-edge-secrets.sh --create
  4 setup-cert.sh                    $([[ $MODE == external-oauth ]] && echo '(JWT keystore and provider)' || echo '(skipped: external-oauth only)')
  5 deploy-sn.sh --create --e2e-users
  6 smoke-test.sh
  7 run-atf.sh
  8 playwright --project=setup --project=live   (E2E_AUTH_MODE=$MODE; writes only to run-created incidents)
  9 teardown.sh $MODE down$([[ $TEARDOWN == 1 ]] || echo '   (skipped: pass --teardown)')
PLAN
[[ "$DRY" == 1 ]] && exit 0
# Every cycle builds the server image: stop before the stack is created when Docker is down.
require_docker
[[ "$YES" == 1 ]] || die "this creates live resources; review the plan, then re-run with --yes"

# A PDI that is asleep answers 200 with the developer-portal hibernation page, not the login page.
step "PDI wake check"
PAGE="$(curl -sS -m 30 -L "$INSTANCE/login.do" 2>/dev/null || true)"
if [[ -z "$PAGE" ]] || grep -qiE 'hibernat|instance is (sleeping|waking|offline)|wake (up )?(your )?instance' <<<"$PAGE"; then
  die "the instance is not awake. Sign in at https://developer.servicenow.com, open Manage instance and wake it, then re-run"
fi
grep -q 'user_name' <<<"$PAGE" || die "the instance answered without a login page; check SERVICENOW_INSTANCE_URL"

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

step "deploy SPCS"; "${STACK[@]}" bash "$SH/deploy-spcs.sh" --create ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "deploy-spcs failed"
step "deploy edge"; "${STACK[@]}" bash "$SH/deploy-edge.sh" --create || die "deploy-edge failed"
step "edge secrets"; "${STACK[@]}" bash "$SH/set-edge-secrets.sh" --create || die "set-edge-secrets failed"
if [[ "$MODE" == external-oauth ]]; then
  step "JWT signing key"; "${STACK[@]}" bash "$SH/setup-cert.sh" || die "setup-cert failed"
fi
step "deploy ServiceNow app"; "${STACK[@]}" bash "$SH/deploy-sn.sh" --create --e2e-users || die "deploy-sn failed"
step "smoke"; "${STACK[@]}" bash "$SH/smoke-test.sh" || die "smoke test failed"
step "ATF"; "${STACK[@]}" bash "$SH/run-atf.sh" || die "ATF suite failed"
step "use (Playwright)"
(cd "$ROOT" && E2E_AUTH_MODE="$MODE" E2E_OVERLAY="${MODE}${RUN_ID:+-$RUN_ID}" \
  npx playwright test --config apps/servicenow/e2e/playwright.config.ts --project=setup --project=live) || die "e2e failed"
info "cycle passed"
