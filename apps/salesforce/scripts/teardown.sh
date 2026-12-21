#!/usr/bin/env bash
# Remove a Salesforce e2e stack. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/salesforce/scripts/teardown.sh <mode> [plan|down] [--run ID] [--yes] [--keep-worker]
#                                         [--verify] [--drop-ingress-policy] [-c <conn>]
#   bash apps/salesforce/scripts/teardown.sh [plan|down] --drop-ingress-policy [--yes] [--verify] [-c <conn>]
#   --run ID       the suffixed stack made by `e2e/run-cycle.sh <mode> --run ID` (names carry E2E_<ID>)
#   --keep-worker  leave the Cloudflare Worker in place
#   --verify       plan only: exit 1 when any object still exists (used after `down`)
#   --drop-ingress-policy  also drop the shared install's AGENTS_SFDC_INGRESS_POLICY (off by default; install doc §12).
#                  It is first unset from the AGENTS_SFDC_* users that carry it; a user outside that prefix stops it.
#                  Without a mode, only the policy is handled.
#
# Modes: external-oauth | keypair-service | pat
# `down` needs --yes. Every step is idempotent; a failed step is reported, the rest still run, and the
# script exits non-zero at the end. Without --run it targets the long-lived per-mode e2e stack. It refuses
# every name in PROTECTED_NAMES (lib/e2e-names.sh): the shared install's service, Worker, CONFIG schema,
# AGENTS_SFDC_EXTOAUTH, IMAGE_REPO, the pool, AGENTS_SFDC_SVC, the ingress policy (unless --drop-ingress-policy) and
# every PAT are never touched. To remove the shared install, follow docs/salesforce/salesforce-install.md §12.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$ROOT/scripts/lib/policy-detach.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/e2e-names.sh"

MODE_ARG=""; CMD="plan"; YES=0; KEEP_WORKER=0; VERIFY=0; CONN=""; RUN_ID=""; DROP_POLICY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    external-oauth|keypair-service|pat) MODE_ARG="$1"; shift ;;
    plan|down) CMD="$1"; shift ;;
    --run) RUN_ID="${2:?}"; shift 2 ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --verify) VERIFY=1; shift ;;
    --drop-ingress-policy) DROP_POLICY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$MODE_ARG" || "$DROP_POLICY" == 1 ]] \
  || die "usage: teardown.sh <external-oauth|keypair-service|pat> [plan|down] [--run ID] [--yes] [--drop-ingress-policy]"
[[ -n "$MODE_ARG" || -z "$RUN_ID" ]] || die "--run needs a mode"
[[ -z "$RUN_ID" ]] || require_run_id "$RUN_ID"
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

BASE_ENV="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
[[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" || ENV_FILE=/dev/null
DB=AGENTS_SFDC_APP_DB
INGRESS_POLICY=AGENTS_SFDC_INGRESS_POLICY
# detach_and_drop_policy unsets the policy only from users with these prefixes (the service user and the e2e users).
POLICY_USER_PREFIXES=(AGENTS_SFDC_)

if [[ -n "$MODE_ARG" ]]; then
  derive_e2e_names
  [[ -z "$RUN_ID" ]] || require_e2e_name "$AGENT_FQN" "$SERVICE" "$SECRET_SCHEMA" "$WORKER"
  require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$E2E_KP_USER" "$EXT_INT" "$WORKER"
  require_e2e_name "${SERVICE##*.}" "$E2E_KP_USER" "$EXT_INT"
  EDGE_URL=""
  [[ ! -f "$OUT_ENV" ]] || EDGE_URL="$(ENV_FILE="$OUT_ENV" envval SALESFORCE_EDGE_URL 2>/dev/null || true)"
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

SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"
require_account_match "$SYSTEM_ACCOUNT"

if [[ -n "$MODE_ARG" ]]; then
  # 4: Worker
  if [[ "$KEEP_WORKER" == 0 ]]; then
    worker_exists_here() { (cd "$ROOT/packages/salesforce-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
    # Cloudflare 10090 ("This Worker does not exist") means already absent: the probe can race a delete.
    obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER}" \
      bash -c 'cd "$1/packages/salesforce-edge" && { out="$(npx wrangler delete --name "$2" --force 2>&1)" && { echo "$out"; exit 0; }; echo "$out"; grep -q "code: 10090" <<<"$out"; }' _ "$ROOT" "$WORKER"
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

  # overlay and manifest
  rm_local() { rm -f -- "$OUT_ENV" "$MANIFEST_FILE"; }
  obj "overlay ${OUT_ENV#"$ROOT"/}" test -e "$OUT_ENV" -- "delete the overlay and the manifest" rm_local
fi

# The shared install's ingress policy, only on request. A user still carrying it makes DROP fail (001492):
# detach_and_drop_policy unsets it from AGENTS_SFDC_* users only and reports anyone else.
if [[ "$DROP_POLICY" == 1 ]]; then
  obj "network policy ${INGRESS_POLICY}" sql_exists "SHOW NETWORK POLICIES LIKE '${INGRESS_POLICY}'" "$INGRESS_POLICY" -- \
    "unset it from ${POLICY_USER_PREFIXES[*]}* users that carry it, then DROP NETWORK POLICY ${INGRESS_POLICY}" \
    detach_and_drop_policy "$INGRESS_POLICY" "${POLICY_USER_PREFIXES[@]}"
fi

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
if [[ "$DROP_POLICY" == 1 ]]; then
  info "Left IMAGE_REPO, AGENTS_SFDC_APP_POOL, AGENTS_SFDC_SVC and every PAT in place."
else
  info "Left IMAGE_REPO, AGENTS_SFDC_APP_POOL, AGENTS_SFDC_SVC, ${INGRESS_POLICY} and every PAT in place."
fi
[[ -z "$MODE_ARG" ]] || info "Salesforce org metadata is not removed. If the run deployed to a scratch org, delete the org: sf org delete scratch -o <alias>"
