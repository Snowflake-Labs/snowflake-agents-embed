#!/usr/bin/env bash
# Deploy -> use -> (optional) teardown cycle for one web-sdk auth mode.
#   bash apps/web-sdk/e2e/run-cycle.sh <mode> [--run ID] [--teardown] [--yes] [-c <conn>] [--dry-run]
#
# Modes: embedder-jwt | oidc | keypair-service | pat. Steps: fill-secrets --apply -> deploy-spcs -> set-edge-secrets
# -> deploy-edge -> smoke-test -> Playwright live project -> teardown (only with --teardown, from a trap). Every step
# runs against the run-scoped overlay apps/web-sdk/.env.e2e.<mode>[-<run>] and the names from
# scripts/lib/e2e-names.sh, never the shared install: the overlay's EDGE_WORKER_NAME must be the run Worker, its
# WEB_SDK_AUTH_MODE the mode, its SPCS_BASE and WEB_SDK_EDGE_URL must differ from .env, and its
# ALLOWED_EMBED_ORIGINS must list the e2e embedder origin. Needs --yes (without it, it prints the plan and exits).
# Never prints a secret.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/preflight.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/apps/web-sdk/scripts/lib/e2e-names.sh"

MODE=""; RUN_ID=""; TEARDOWN=0; YES=0; DRY=0; CONN_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    embedder-jwt|oidc|keypair-service|pat) MODE="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --teardown) TEARDOWN=1; shift ;;
    --yes) YES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -c|--connection) CONN_ARGS=(-c "${2:?}"); shift 2 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || die "usage: run-cycle.sh <embedder-jwt|oidc|keypair-service|pat> [--run ID] [--teardown] [--yes]"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"

SH="$ROOT/apps/web-sdk/scripts"
RUN_ARGS=(); [[ -n "$RUN_ID" ]] && RUN_ARGS=(--run "$RUN_ID")
BASE_ENV="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
TEST_ENV="$ROOT/apps/web-sdk/.env.test"
MODE_ARG="$MODE"; derive_e2e_names
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$WORKER" "$EXT_INT" "$E2E_KP_USER"
require_e2e_name "${SERVICE##*.}" "$EXT_INT" "$E2E_KP_USER"
[[ -z "$RUN_ID" ]] || require_e2e_name "$SECRET_SCHEMA" "$WORKER"

# The overlay must name the run stack, not the shared one. Values are compared, never printed.
[[ -f "$OUT_ENV" ]] || die "no overlay ${OUT_ENV#"$ROOT"/}. Copy apps/web-sdk/.env to it and set EDGE_WORKER_NAME=$WORKER,
   WEB_SDK_AUTH_MODE=$MODE, WEB_SDK_EDGE_URL, SPCS_BASE (the run service's ingress) and ALLOWED_EMBED_ORIGINS. See apps/web-sdk/e2e/README.md."
ov() { ENV_FILE="$OUT_ENV" envval "$1"; }
base() { [[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" envval "$1" || true; }
tv() { [[ -f "$TEST_ENV" ]] && ENV_FILE="$TEST_ENV" envval "$1" || true; }
[[ "$(ov EDGE_WORKER_NAME)" == "$WORKER" ]] || die "overlay EDGE_WORKER_NAME must be $WORKER"
[[ "$(ov WEB_SDK_AUTH_MODE)" == "$MODE" ]] || die "overlay WEB_SDK_AUTH_MODE must be $MODE"
[[ -n "$(ov SPCS_BASE)" && "$(ov SPCS_BASE)" != "$(base SPCS_BASE)" ]] \
  || die "overlay SPCS_BASE is empty or equals the shared install's; set it to ${SERVICE##*.}'s ingress URL"
[[ -n "$(ov WEB_SDK_EDGE_URL)" && "$(ov WEB_SDK_EDGE_URL)" != "$(base WEB_SDK_EDGE_URL)" ]] \
  || die "overlay WEB_SDK_EDGE_URL is empty or equals the shared install's; set it to the $WORKER URL"
[[ "$(ov WEB_SDK_ALLOW_LOCALHOST_ORIGIN)" != 1 ]] || die "overlay sets WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1; a deployed edge must not"
EMBED_ORIGIN="${WEB_SDK_E2E_EMBED_ORIGIN:-$(tv WEB_SDK_E2E_EMBED_ORIGIN)}"; EMBED_ORIGIN="${EMBED_ORIGIN:-https://embedder-e2e.example.com}"
[[ ",$(ov ALLOWED_EMBED_ORIGINS | tr -d ' ')," == *",$EMBED_ORIGIN,"* ]] \
  || die "overlay ALLOWED_EMBED_ORIGINS must include the e2e embedder origin $EMBED_ORIGIN"
STACK=(env ENV_FILE="$OUT_ENV" SERVICE="$SERVICE" SECRET_SCHEMA="$SECRET_SCHEMA")

cat <<PLAN
mode $MODE${RUN_ID:+, run $RUN_ID}  (overlay ${OUT_ENV#"$ROOT"/})
  service $SERVICE, secrets $SECRET_SCHEMA, Worker $WORKER, embedder $EMBED_ORIGIN
  1 fill-secrets.sh --apply          (writes $SECRET_SCHEMA; creates the schema if missing)
  2 deploy-spcs.sh                   (ALTER; create the service first with deploy-spcs.sh --create against the overlay)
  3 set-edge-secrets.sh --create
  4 deploy-edge.sh --create
  5 smoke-test.sh
  6 playwright --project=live        (E2E_AUTH_MODE=$MODE; read-only prompts, onAction only records)
  7 teardown.sh $MODE down$([[ $TEARDOWN == 1 ]] || echo '   (skipped: pass --teardown)')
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

step "fill secrets"; "${STACK[@]}" bash "$SH/fill-secrets.sh" --apply ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "fill-secrets failed"
step "deploy SPCS"; "${STACK[@]}" bash "$SH/deploy-spcs.sh" ${CONN_ARGS[@]+"${CONN_ARGS[@]}"} || die "deploy-spcs failed"
step "edge secrets"; "${STACK[@]}" bash "$SH/set-edge-secrets.sh" --create || die "set-edge-secrets failed"
step "deploy edge"; "${STACK[@]}" bash "$SH/deploy-edge.sh" --create || die "deploy-edge failed"
step "smoke"; "${STACK[@]}" bash "$SH/smoke-test.sh" || die "smoke test failed"
step "use (Playwright)"
(cd "$ROOT" && E2E_AUTH_MODE="$MODE" E2E_OVERLAY="${MODE}${RUN_ID:+-$RUN_ID}" WEB_SDK_E2E_EMBED_ORIGIN="$EMBED_ORIGIN" \
  npx playwright test --config apps/web-sdk/e2e/playwright.config.ts --project=live) || die "e2e failed"
info "cycle passed"
