#!/usr/bin/env bash
# Remove a ServiceNow e2e stack. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/servicenow/scripts/teardown.sh <mode> [plan|down] [--run ID] [--yes] [--keep-worker]
#                                          [--keep-instance] [--verify] [-c <conn>]
#   <mode>           external-oauth | snowflake-oauth | keypair-service | pat
#   --run ID         the suffixed stack made by `e2e/run-cycle.sh <mode> --run ID` (names carry E2E_<ID>)
#   --keep-worker    leave the Cloudflare Worker in place
#   --keep-instance  leave the ServiceNow side in place (scoped app, signing key, JWT provider, e2e users)
#   --verify         plan only: exit 1 when any object still exists (used after `down`)
#
# `down` needs --yes. Every step is idempotent; a failed step is reported, the rest still run, and the
# script exits non-zero at the end. Without --run it targets the long-lived per-mode e2e stack. It refuses
# every name in PROTECTED_NAMES (lib/e2e-names.sh): the shared install's service, Worker, CONFIG schema,
# AGENTS_SN_EXTOAUTH, AGENTS_SN_OAUTH, IMAGE_REPO, the pool, AGENTS_SN_SVC, the ingress policy and every PAT are
# never touched. On the instance it removes the app named by the overlay's (else .env's) SERVICENOW_SCOPE, the
# "Snowflake Agents (<scope>)" certificate, JWT Keys and JWT Provider, and the sn_e2e_* users; use a PDI or a
# sub-production instance for e2e. To remove the shared install, follow docs/servicenow/servicenow-install.md §12.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/e2e-names.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/sn.sh"

MODE_ARG=""; CMD="plan"; YES=0; KEEP_WORKER=0; KEEP_INSTANCE=0; VERIFY=0; CONN=""; RUN_ID=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    external-oauth|snowflake-oauth|keypair-service|pat) MODE_ARG="$1"; shift ;;
    plan|down) CMD="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --keep-instance) KEEP_INSTANCE=1; shift ;;
    --verify) VERIFY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE_ARG" ]] || die "usage: teardown.sh <external-oauth|snowflake-oauth|keypair-service|pat> [plan|down] [--run ID] [--yes]"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

BASE_ENV="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
[[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" || ENV_FILE=/dev/null
derive_e2e_names

DB=AGENTS_SN_APP_DB
[[ -z "$RUN_ID" ]] || require_e2e_name "$AGENT_FQN" "$SERVICE" "$SECRET_SCHEMA" "$WORKER"
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$E2E_KP_USER" "$EXT_INT" "$OAUTH_INT" "$WORKER"
require_e2e_name "${SERVICE##*.}" "$E2E_KP_USER" "$EXT_INT" "$OAUTH_INT"

EDGE_URL=""
[[ ! -f "$OUT_ENV" ]] || EDGE_URL="$(ENV_FILE="$OUT_ENV" envval SERVICENOW_EDGE_URL 2>/dev/null || true)"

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
  if [[ "$state" == missing ]]; then info "already absent"; return 0; fi
  if "${act[@]}"; then return 0; fi
  warn "failed: $desc"
  FAILED=$((FAILED + 1))
}

drop_sql() { snow_sql -q "$1"; }

SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"
require_account_match "$SYSTEM_ACCOUNT"

# 4: Worker
if [[ "$KEEP_WORKER" == 0 ]]; then
  worker_exists_here() { (cd "$ROOT/packages/servicenow-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1/packages/servicenow-edge" && npx wrangler delete --name "$2" --force' _ "$ROOT" "$WORKER"
fi

# 5: service
obj "service ${SERVICE}" sql_exists "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${DB}.PUBLIC" "${SERVICE##*.}" -- \
  "DROP SERVICE IF EXISTS ${SERVICE}" drop_sql "DROP SERVICE IF EXISTS ${SERVICE}"

# 6: per-run agent (run stacks only; the shared agent is never ours)
if [[ -n "$AGENT_FQN" ]]; then
  obj "agent ${AGENT_FQN}" sql_exists "SHOW AGENTS LIKE '${AGENT_FQN##*.}' IN SCHEMA ${AGENT_FQN%.*}" "${AGENT_FQN##*.}" -- \
    "DROP AGENT IF EXISTS ${AGENT_FQN}" drop_sql "DROP AGENT IF EXISTS ${AGENT_FQN}"
fi

# integrations
if [[ "$MODE_ARG" == external-oauth ]]; then
  obj "integration ${EXT_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${EXT_INT}'" "$EXT_INT" -- \
    "DROP SECURITY INTEGRATION IF EXISTS ${EXT_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${EXT_INT}"
fi
if [[ "$MODE_ARG" == snowflake-oauth ]]; then
  obj "integration ${OAUTH_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${OAUTH_INT}'" "$OAUTH_INT" -- \
    "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}"
fi

# principals
if [[ "$MODE_ARG" == keypair-service ]]; then
  obj "user ${E2E_KP_USER}" sql_exists "SHOW USERS LIKE '${E2E_KP_USER}'" "$E2E_KP_USER" -- \
    "DROP USER IF EXISTS ${E2E_KP_USER}" drop_sql "DROP USER IF EXISTS ${E2E_KP_USER}"
  obj "role ${E2E_KP_USER}" sql_exists "SHOW ROLES LIKE '${E2E_KP_USER}'" "$E2E_KP_USER" -- \
    "DROP ROLE IF EXISTS ${E2E_KP_USER}" drop_sql "DROP ROLE IF EXISTS ${E2E_KP_USER}"
fi

# secrets schema (last Snowflake object: it holds the service's secrets)
obj "schema ${DB}.${SECRET_SCHEMA}" sql_exists "SHOW SCHEMAS LIKE '${SECRET_SCHEMA}' IN DATABASE ${DB}" "$SECRET_SCHEMA" -- \
  "DROP SCHEMA IF EXISTS ${DB}.${SECRET_SCHEMA} CASCADE" drop_sql "DROP SCHEMA IF EXISTS ${DB}.${SECRET_SCHEMA} CASCADE"

# ServiceNow instance: e2e users, JWT provider, JWT Keys, certificate, then the scoped app.
SN_SCOPE=""
[[ ! -f "$OUT_ENV" ]] || SN_SCOPE="$(ENV_FILE="$OUT_ENV" envval SERVICENOW_SCOPE 2>/dev/null || true)"
[[ -n "$SN_SCOPE" ]] || SN_SCOPE="$(envval SERVICENOW_SCOPE 2>/dev/null || true)"
if [[ "$KEEP_INSTANCE" == 0 && -n "$SN_SCOPE" && -n "$(envval SERVICENOW_INSTANCE_URL 2>/dev/null || true)" ]]; then
  [[ "$SN_SCOPE" =~ ^x_[a-z0-9_]+$ ]] || die "SERVICENOW_SCOPE=$SN_SCOPE is not a scope name"
  sn_init; trap sn_cleanup EXIT
  SN_ALLOW_FAIL=1; export SN_ALLOW_FAIL
  sn_has() { [[ -n "$(sn_find "$1" "$2")" ]]; }
  sn_drop() { local id; id="$(sn_find "$1" "$2")"; [[ -z "$id" ]] && return 0; sn_delete "/api/now/table/$1/$id" >/dev/null; [[ "$(sn_status)" == 204 || "$(sn_status)" == 200 ]]; }
  for u in $E2E_SN_USERS; do
    obj "instance user ${u}" sn_has sys_user "user_name=$u" -- "delete sys_user $u" sn_drop sys_user "user_name=$u"
  done
  SN_NAME="Snowflake Agents ($SN_SCOPE)"
  obj "instance JWT provider ${SN_NAME}" sn_has jwt_provider "name=$SN_NAME" -- "delete jwt_provider" sn_drop jwt_provider "name=$SN_NAME"
  obj "instance JWT keys ${SN_NAME}" sn_has jwt_keystore_aliases "name=$SN_NAME" -- "delete jwt_keystore_aliases" sn_drop jwt_keystore_aliases "name=$SN_NAME"
  obj "instance certificate ${SN_NAME}" sn_has sys_certificate "name=$SN_NAME" -- "delete sys_certificate" sn_drop sys_certificate "name=$SN_NAME"
  # sys_store_app reads 403 over the API on PDIs; the app is found through sys_scope (its sys_app shares the sys_id).
  obj "instance app ${SN_SCOPE}" sn_has sys_scope "scope=$SN_SCOPE" -- "delete sys_app ${SN_SCOPE} (removes its application files)" \
    sn_drop sys_app "scope=$SN_SCOPE"
  unset SN_ALLOW_FAIL
fi

# overlay and manifest
rm_local() { rm -f -- "$OUT_ENV" "$MANIFEST_FILE"; }
obj "overlay ${OUT_ENV#"$ROOT"/}" test -e "$OUT_ENV" -- "delete the overlay and the manifest" rm_local

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
info "Left IMAGE_REPO, AGENTS_SN_APP_POOL, AGENTS_SN_SVC and every PAT in place."
[[ "$KEEP_INSTANCE" == 0 ]] || info "Left the ServiceNow side in place (--keep-instance)."
