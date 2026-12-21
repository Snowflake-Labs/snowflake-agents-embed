#!/usr/bin/env bash
# Remove a ServiceNow e2e stack. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/servicenow/scripts/teardown.sh <mode> [plan|down] [--run ID] [--yes] [--keep-worker]
#                                          [--keep-instance] [--instance-app] [--drop-ingress-policy] [--verify] [-c <conn>]
#   bash apps/servicenow/scripts/teardown.sh [plan|down] --drop-ingress-policy [--yes] [-c <conn>]
#   <mode>           external-oauth | snowflake-oauth | keypair-service | pat
#   --run ID         the suffixed stack made by `e2e/run-cycle.sh <mode> --run ID` (names carry E2E_<ID>)
#   --keep-worker    leave the Cloudflare Worker in place
#   --keep-instance  leave the ServiceNow side in place (scoped app, signing key, JWT provider, e2e users)
#   --verify         plan only: exit 1 when any object still exists (used after `down`)
#   --instance-app   with no overlay scope, target the .env SERVICENOW_SCOPE's app, JWT provider and certificate
#   --drop-ingress-policy  also drop the shared AGENTS_SN_INGRESS_POLICY (install doc §12), after unsetting it from the
#                    AGENTS_SN_* and SN_E2E_* users that carry it; any other user is reported and left alone. Off by
#                    default. With no <mode> only this step runs.
#
# `down` needs --yes. Every step is idempotent; a failed step is reported, the rest still run, and the
# script exits non-zero at the end. Without --run it targets the long-lived per-mode e2e stack. It refuses
# every name in PROTECTED_NAMES (lib/e2e-names.sh): the shared install's service, Worker, CONFIG schema,
# AGENTS_SN_EXTOAUTH, AGENTS_SN_OAUTH, IMAGE_REPO, the pool, AGENTS_SN_SVC, the ingress policy (unless
# --drop-ingress-policy) and every PAT are never touched. On the instance it removes the app named by the overlay's
# SERVICENOW_SCOPE (the .env scope only with --instance-app), the "Snowflake Agents (<scope>)" certificate, JWT Keys
# and JWT Provider, and the sn_e2e_* users; use a PDI or a sub-production instance for e2e. To remove the shared
# install, follow docs/servicenow/servicenow-install.md §12.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$ROOT/scripts/lib/policy-detach.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/e2e-names.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/sn.sh"

MODE_ARG=""; CMD="plan"; YES=0; KEEP_WORKER=0; KEEP_INSTANCE=0; INSTANCE_APP=0; VERIFY=0; CONN=""; RUN_ID=""; DROP_POLICY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    external-oauth|snowflake-oauth|keypair-service|pat) MODE_ARG="$1"; shift ;;
    plan|down) CMD="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --keep-instance) KEEP_INSTANCE=1; shift ;;
    --instance-app) INSTANCE_APP=1; shift ;;
    --drop-ingress-policy) DROP_POLICY=1; shift ;;
    --verify) VERIFY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE_ARG" || "$DROP_POLICY" == 1 ]] \
  || die "usage: teardown.sh <external-oauth|snowflake-oauth|keypair-service|pat> [plan|down] [--run ID] [--yes] [--drop-ingress-policy]"
[[ -n "$MODE_ARG" || -z "$RUN_ID" ]] || die "--run needs a <mode>"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

BASE_ENV="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
[[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" || ENV_FILE=/dev/null
DB=AGENTS_SN_APP_DB
INGRESS_POLICY=AGENTS_SN_INGRESS_POLICY
# Users whose policy this teardown may unset: the service user, other AGENTS_SN_* users and the e2e users.
POLICY_PREFIXES=(AGENTS_SN_ SN_E2E_)
EDGE_URL=""
if [[ -n "$MODE_ARG" ]]; then
  derive_e2e_names
  [[ -z "$RUN_ID" ]] || require_e2e_name "$AGENT_FQN" "$SERVICE" "$SECRET_SCHEMA" "$WORKER"
  require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$E2E_KP_USER" "$EXT_INT" "$OAUTH_INT" "$WORKER"
  require_e2e_name "${SERVICE##*.}" "$E2E_KP_USER" "$EXT_INT" "$OAUTH_INT"
  [[ ! -f "$OUT_ENV" ]] || EDGE_URL="$(ENV_FILE="$OUT_ENV" envval SERVICENOW_EDGE_URL 2>/dev/null || true)"
fi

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

finish() {
  if [[ "$CMD" == plan ]]; then
    info "${LEFT} object(s) exist"
    [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
    exit 0
  fi
  [[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
  [[ -z "$MODE_ARG" ]] || info "Left IMAGE_REPO, AGENTS_SN_APP_POOL, AGENTS_SN_SVC and every PAT in place."
  [[ "$KEEP_INSTANCE" == 0 || -z "$MODE_ARG" ]] || info "Left the ServiceNow side in place (--keep-instance)."
  exit 0
}

SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"
require_account_match "$SYSTEM_ACCOUNT"

# Ingress policy (only with --drop-ingress-policy): detached from our users first, so the DROP cannot fail on them.
if [[ "$DROP_POLICY" == 1 ]]; then
  policy_exists() { sql_exists "SHOW NETWORK POLICIES" "$INGRESS_POLICY"; }
  drop_ingress_policy() { detach_and_drop_policy "$INGRESS_POLICY" "${POLICY_PREFIXES[@]}"; }
  obj "network policy ${INGRESS_POLICY}" policy_exists -- \
    "unset it from ${POLICY_PREFIXES[*]}* users that carry it, then DROP NETWORK POLICY IF EXISTS ${INGRESS_POLICY}" \
    drop_ingress_policy
fi
[[ -n "$MODE_ARG" ]] || finish

# 4: Worker
if [[ "$KEEP_WORKER" == 0 ]]; then
  worker_exists_here() { (cd "$ROOT/packages/servicenow-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  # Cloudflare 10090 ("This Worker does not exist") means already absent: the probe can race a delete.
  obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1/packages/servicenow-edge" && { out="$(npx wrangler delete --name "$2" --force 2>&1)" && { echo "$out"; exit 0; }; echo "$out"; grep -q "code: 10090" <<<"$out"; }' _ "$ROOT" "$WORKER"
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
# The .env scope is the shared install's: removing its app, JWT provider, keys and certificate needs --instance-app.
if [[ -z "$SN_SCOPE" && "$INSTANCE_APP" == 1 ]]; then SN_SCOPE="$(envval SERVICENOW_SCOPE 2>/dev/null || true)"; fi
[[ -n "$SN_SCOPE" || "$KEEP_INSTANCE" == 1 ]] || warn "no overlay scope: skipping the instance app, JWT provider and certificate (add --instance-app to target the .env scope)"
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
  # sys_store_app reads 403 over the API on PDIs; sn_scope_id reads sys_scope, then sys_app (same sys_id).
  sn_has_app() { [[ -n "$(sn_scope_id "$1")" ]]; }
  obj "instance app ${SN_SCOPE}" sn_has_app "$SN_SCOPE" -- "delete sys_app ${SN_SCOPE} (removes its application files)" \
    sn_drop sys_app "scope=$SN_SCOPE"
  unset SN_ALLOW_FAIL
fi

# overlay and manifest
rm_local() { rm -f -- "$OUT_ENV" "$MANIFEST_FILE"; }
obj "overlay ${OUT_ENV#"$ROOT"/}" test -e "$OUT_ENV" -- "delete the overlay and the manifest" rm_local

finish
