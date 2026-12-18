#!/usr/bin/env bash
# Remove a Tableau e2e stack. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/tableau/scripts/teardown.sh <mode> [plan|down] [--run ID] [--yes] [--keep-worker]
#                                         [--shared] [--verify] [-c <conn>]
#   --run ID       the suffixed stack made by `e2e-stack.sh <mode> up --run ID` (names carry E2E_<ID>)
#   --keep-worker  leave the Cloudflare Worker in place
#   --shared       also drop the shared NOGRANT/BLOCKED test principals and the block policy
#   --verify       plan only: exit 1 when any object still exists (used after `down`)
#
# Modes: snowflake-oauth | external-oauth | keypair-service | pat
# `down` needs --yes. Every step is idempotent; a failed step is reported, the rest still run, and the
# script exits non-zero at the end. Without --run it targets the long-lived per-mode stack. Never touches
# the IMAGE_REPO, the compute pool, AGENTS_TABLEAU_SVC, the ingress policy or any PAT.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/e2e-names.sh"

MODE_ARG=""; CMD="plan"; YES=0; KEEP_WORKER=0; SHARED=0; VERIFY=0; CONN=""; RUN_ID=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    snowflake-oauth|external-oauth|keypair-service|pat) MODE_ARG="$1"; shift ;;
    plan|down) CMD="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --shared) SHARED=1; shift ;;
    --verify) VERIFY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE_ARG" ]] || die "usage: teardown.sh <snowflake-oauth|external-oauth|keypair-service|pat> [plan|down] [--run ID] [--yes]"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

BASE_ENV="${ENV_FILE:-$ROOT/apps/tableau/.env}"
derive_e2e_names
[[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" || ENV_FILE=/dev/null

DB=AGENTS_TABLEAU_APP_DB
[[ -z "$RUN_ID" ]] || require_e2e_name "$AGENT_FQN" "$SERVICE" "$SECRET_SCHEMA" "$WORKER"
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$E2E_KP_USER"
[[ "$MODE_ARG" != snowflake-oauth ]] || require_not_protected "$OAUTH_INT"
[[ "$MODE_ARG" != external-oauth || -n "$RUN_ID" ]] || info "external-oauth without --run drops the shared AGENTS_TABLEAU_EXTOAUTH integration"

WB_BASE="${E2E_BASE_WORKBOOK:-Superstore-snowflake-agents}"
WB_NAME="${WB_BASE}-${MODE_ARG}${RUN_ID:+-$RUN_ID}"
EDGE_URL=""
[[ ! -f "$OUT_ENV" ]] || EDGE_URL="$(ENV_FILE="$OUT_ENV" envval TABLEAU_EDGE_URL 2>/dev/null || true)"

FAILED=0
LEFT=0

# sql_exists SHOW_SQL NAME — true when the SHOW output mentions NAME.
sql_exists() {
  snow_sql --format json -q "$1" 2>/dev/null | grep -qi -- "\"$2\""
}

# obj LABEL EXISTS_CMD... -- ACTION_DESC ACTION_CMD...
# plan: report exists/missing. down: run the action and count a failure.
obj() {
  local label="$1"; shift
  local -a check=() act=()
  while [[ "$1" != -- ]]; do check+=("$1"); shift; done
  shift
  local desc="$1"; shift
  act=("$@")
  local state=missing
  if "${check[@]}"; then state=exists; LEFT=$((LEFT + 1)); fi
  if [[ "$CMD" == plan ]]; then
    printf '%-8s %s\n         -> %s\n' "$state" "$label" "$desc"
    return 0
  fi
  step "$label"
  if "${act[@]}"; then return 0; fi
  warn "failed: $desc"
  FAILED=$((FAILED + 1))
}

drop_sql() { snow_sql -q "$1"; }

SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"
require_account_match "$SYSTEM_ACCOUNT"

# 1-2: Tableau Cloud (workbook, safe-list entry). Run stacks only: the long-lived workbooks are not ours to remove.
if [[ -n "$RUN_ID" && -f "$BASE_ENV" ]]; then
  wb_exists() { python3 "$ROOT/apps/tableau/scripts/publish-workbook.py" --env "$BASE_ENV" --delete "$WB_NAME" --check 2>/dev/null | grep -q '"deleted": 1'; }
  obj "workbook ${WB_NAME}" wb_exists -- "unpublish ${WB_NAME}" \
    python3 "$ROOT/apps/tableau/scripts/publish-workbook.py" --env "$BASE_ENV" --delete "$WB_NAME"
  if [[ -n "$EDGE_URL" ]]; then
    safe_exists() { python3 "$ROOT/apps/tableau/scripts/site-extensions.py" remove --edge "$EDGE_URL" --env "$BASE_ENV" 2>/dev/null | grep -q '^remove '; }
    obj "safe-list ${EDGE_URL}" safe_exists -- "site-extensions.py remove --edge ${EDGE_URL}" \
      python3 "$ROOT/apps/tableau/scripts/site-extensions.py" remove --yes --edge "$EDGE_URL" --env "$BASE_ENV"
  fi
fi

# 4: Worker
if [[ "$KEEP_WORKER" == 0 ]]; then
  worker_exists_here() { (cd "$ROOT/packages/tableau-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1/packages/tableau-edge" && npx wrangler delete --name "$2" --force' _ "$ROOT" "$WORKER"
fi

# 5: service
obj "service ${SERVICE}" sql_exists "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${DB}.PUBLIC" "${SERVICE##*.}" -- \
  "DROP SERVICE IF EXISTS ${SERVICE}" drop_sql "DROP SERVICE IF EXISTS ${SERVICE}"

# 6: per-run agent (run stacks only; the shared agent is never ours)
if [[ -n "$AGENT_FQN" ]]; then
  obj "agent ${AGENT_FQN}" sql_exists "SHOW AGENTS LIKE '${AGENT_FQN##*.}' IN SCHEMA ${AGENT_FQN%.*}" "${AGENT_FQN##*.}" -- \
    "DROP AGENT IF EXISTS ${AGENT_FQN}" drop_sql "DROP AGENT IF EXISTS ${AGENT_FQN}"
fi

# 7: integrations
if [[ "$MODE_ARG" == snowflake-oauth ]]; then
  obj "integration ${OAUTH_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${OAUTH_INT}'" "$OAUTH_INT" -- \
    "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}"
fi
if [[ "$MODE_ARG" == external-oauth ]]; then
  obj "integration ${EXT_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${EXT_INT}'" "$EXT_INT" -- \
    "DROP SECURITY INTEGRATION IF EXISTS ${EXT_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${EXT_INT}"
fi

# 8: principals
if [[ "$MODE_ARG" == keypair-service ]]; then
  obj "user ${E2E_KP_USER}" sql_exists "SHOW USERS LIKE '${E2E_KP_USER}'" "$E2E_KP_USER" -- \
    "DROP USER IF EXISTS ${E2E_KP_USER}" drop_sql "DROP USER IF EXISTS ${E2E_KP_USER}"
  obj "role ${E2E_KP_USER}" sql_exists "SHOW ROLES LIKE '${E2E_KP_USER}'" "$E2E_KP_USER" -- \
    "DROP ROLE IF EXISTS ${E2E_KP_USER}" drop_sql "DROP ROLE IF EXISTS ${E2E_KP_USER}"
fi
if [[ "$SHARED" == 1 ]]; then
  for p in AGENTS_TABLEAU_E2E_NOGRANT AGENTS_TABLEAU_E2E_BLOCKED; do
    obj "shared user ${p}" sql_exists "SHOW USERS LIKE '${p}'" "$p" -- "DROP USER IF EXISTS ${p}" drop_sql "DROP USER IF EXISTS ${p}"
    obj "shared role ${p}" sql_exists "SHOW ROLES LIKE '${p}'" "$p" -- "DROP ROLE IF EXISTS ${p}" drop_sql "DROP ROLE IF EXISTS ${p}"
  done
  obj "shared policy AGENTS_TABLEAU_E2E_BLOCK_POLICY" sql_exists "SHOW NETWORK POLICIES LIKE 'AGENTS_TABLEAU_E2E_BLOCK_POLICY'" AGENTS_TABLEAU_E2E_BLOCK_POLICY -- \
    "DROP NETWORK POLICY IF EXISTS AGENTS_TABLEAU_E2E_BLOCK_POLICY" drop_sql "DROP NETWORK POLICY IF EXISTS AGENTS_TABLEAU_E2E_BLOCK_POLICY"
fi

# 10: secrets schema (last Snowflake object: it holds the service's secrets)
obj "schema ${DB}.${SECRET_SCHEMA}" sql_exists "SHOW SCHEMAS LIKE '${SECRET_SCHEMA}' IN DATABASE ${DB}" "$SECRET_SCHEMA" -- \
  "DROP SCHEMA IF EXISTS ${DB}.${SECRET_SCHEMA} CASCADE" drop_sql "DROP SCHEMA IF EXISTS ${DB}.${SECRET_SCHEMA} CASCADE"

# 12: overlay and manifest
rm_local() { rm -f -- "$OUT_ENV" "${OUT_ENV}.oauth.pem" "$MANIFEST_FILE"; }
obj "overlay ${OUT_ENV#"$ROOT"/}" test -e "$OUT_ENV" -- "delete the overlay, its OAuth key and the manifest" rm_local

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
info "Left IMAGE_REPO, AGENTS_TABLEAU_APP_POOL, ${E2E_KP_POLICY:-AGENTS_TABLEAU_INGRESS_POLICY} and every PAT in place"
