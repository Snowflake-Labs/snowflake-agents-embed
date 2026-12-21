#!/usr/bin/env bash
# Remove the Power BI Path A install. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/powerbi/scripts/teardown.sh [plan|down] [--yes] [--keep-worker] [--drop-ingress-policy] [--verify]
#                                         [-c <conn>]
#   --keep-worker          leave the Cloudflare Worker agents-embed-powerbi in place (the docs stack keeps it)
#   --drop-ingress-policy  also drop AGENTS_POWERBI_INGRESS_POLICY, first unsetting it from AGENTS_POWERBI_* users
#                          (a user outside that prefix that carries it is reported and left; the drop then fails)
#   --verify               plan only: exit 1 when any listed object still exists (used after `down`)
#
# Power BI has no e2e run stacks (its e2e publishes Fabric items only), so this removes the one long-lived install
# that docs/powerbi/powerbi-install.md section 10 describes: Worker, service, ingress policy (opt-in), EAI, pool,
# AGENTS_POWERBI_SVC (and its PATs), AGENTS_POWERBI_USER and AGENTS_POWERBI_DB. Before the role is dropped its
# grants are saved to apps/powerbi/.teardown/AGENTS_POWERBI_USER.sql (gitignored); replay them after the re-install
# with `bash scripts/role-grants.sh replay --host powerbi`. `down` needs --yes and SNOWFLAKE_ACCOUNT in
# apps/powerbi/.env (checked against the connection first). Every step is idempotent; a failed step is reported,
# the rest still run, and the script exits non-zero at the end. Only AGENTS_POWERBI_* names are touched. Never
# touched: the org visual and Fabric reports, Entra apps, External OAuth integrations, the account network policy,
# Cortex agents and other hosts' objects.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/policy-detach.sh"
source "$ROOT/scripts/lib/role-grants.sh"

CMD="plan"; YES=0; KEEP_WORKER=0; DROP_POLICY=0; VERIFY=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    plan|down) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --drop-ingress-policy) DROP_POLICY=1; shift ;;
    --verify) VERIFY=1; shift ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes the live Power BI install; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

DB=AGENTS_POWERBI_DB
SERVICE="${DB}.PUBLIC.AGENTS_POWERBI"
POOL=AGENTS_POWERBI_POOL
EAI=AGENTS_POWERBI_EAI
POLICY=AGENTS_POWERBI_INGRESS_POLICY
SVC_USER=AGENTS_POWERBI_SVC
ROLE=AGENTS_POWERBI_USER
WORKER=agents-embed-powerbi
GRANTS_FILE="$ROOT/apps/powerbi/.teardown/${ROLE}.sql"
# Users whose network policy this teardown may unset.
POLICY_USER_PREFIXES=(AGENTS_POWERBI_)
# Shared and other hosts' objects: refused whatever the names above become.
PROTECTED_NAMES="SNOWFLAKE SUPERSTORE ACCOUNTADMIN SYSADMIN SECURITYADMIN PUBLIC AGENTS_TEAMS_APP_DB AGENTS_TABLEAU_APP_DB
  AGENTS_SIGMA_APP_DB AGENTS_SFDC_APP_DB AGENTS_SLACK_APP_DB AGENTS_SN_APP_DB AGENTS_JIRA_APP_DB AGENTS_SAP_APP_DB
  AGENTS_WEBSDK_APP_DB agents-embed-teams agents-embed-tableau agents-embed-sigma agents-embed-salesforce
  agents-embed-slack agents-embed-servicenow agents-embed-jira agents-embed-sap agents-embed-web-sdk"
require_not_protected "$DB" "${SERVICE##*.}" "$POOL" "$EAI" "$POLICY" "$SVC_USER" "$ROLE" "$WORKER"
for n in "$DB" "${SERVICE##*.}" "$POOL" "$EAI" "$POLICY" "$SVC_USER" "$ROLE" "$WORKER"; do
  [[ "$n" == AGENTS_POWERBI* || "$n" == agents-embed-powerbi ]] || die "refusing ${n}: not a Power BI object"
done

BASE_ENV="${ENV_FILE:-$ROOT/apps/powerbi/.env}"
[[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" || ENV_FILE=/dev/null
SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"
[[ "$CMD" == plan || -n "$SYSTEM_ACCOUNT" ]] || die "down needs SNOWFLAKE_ACCOUNT in apps/powerbi/.env (the account check runs before any DROP)"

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
# The service is owned by SYSADMIN (ACCOUNTADMIN must not own it).
drop_service() { snow_sql --role SYSADMIN -q "DROP SERVICE IF EXISTS ${SERVICE}"; }
drop_pool() {
  snow_sql -q "ALTER COMPUTE POOL IF EXISTS ${POOL} STOP ALL" >/dev/null || true
  snow_sql -q "DROP COMPUTE POOL IF EXISTS ${POOL}"
}
# The role's agent, data and endpoint grants are hand-made (docs § 1): back them up before the DROP.
drop_role() {
  save_role_grants "$ROLE" "$GRANTS_FILE" "$DB" || { warn "could not back up ${ROLE}'s grants; not dropping it"; return 1; }
  info "after the re-install: bash scripts/role-grants.sh replay --host powerbi"
  snow_sql -q "DROP ROLE IF EXISTS ${ROLE}"
}

require_account_match "$SYSTEM_ACCOUNT"

if [[ "$CMD" == plan ]]; then
  info "Manual first (never scripted): delete the org visual in the Power BI admin portal and any Fabric report that"
  info "uses it, or keep them for the next install. A self-hosted Node edge is stopped by hand."
fi

# 1: Worker
if [[ "$KEEP_WORKER" == 0 ]]; then
  worker_exists_here() { (cd "$ROOT/packages/powerbi-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  # Cloudflare 10090 ("This Worker does not exist") means already absent: the probe can race a delete.
  obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER} (its secrets go with it)" \
    bash -c 'cd "$1/packages/powerbi-edge" && { out="$(npx wrangler delete --name "$2" --force 2>&1)" && { echo "$out"; exit 0; }; echo "$out"; grep -q "code: 10090" <<<"$out"; }' _ "$ROOT" "$WORKER"
fi

# 2: service
obj "service ${SERVICE}" sql_exists "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${DB}.PUBLIC" "${SERVICE##*.}" -- \
  "DROP SERVICE IF EXISTS ${SERVICE} (as SYSADMIN)" drop_service

# 3: ingress policy (opt-in; unset from our users first)
if [[ "$DROP_POLICY" == 1 ]]; then
  obj "network policy ${POLICY}" sql_exists "SHOW NETWORK POLICIES LIKE '${POLICY}'" "$POLICY" -- \
    "unset it from ${POLICY_USER_PREFIXES[*]}* users that carry it, then DROP NETWORK POLICY IF EXISTS ${POLICY}" \
    detach_and_drop_policy "$POLICY" "${POLICY_USER_PREFIXES[@]}"
elif [[ "$CMD" == plan ]]; then
  info "network policy ${POLICY}: kept (pass --drop-ingress-policy to drop it)"
fi

# 4: EAI, pool
obj "eai ${EAI}" sql_exists "SHOW EXTERNAL ACCESS INTEGRATIONS LIKE '${EAI}'" "$EAI" -- \
  "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS ${EAI}" drop_sql "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS ${EAI}"
obj "compute pool ${POOL}" sql_exists "SHOW COMPUTE POOLS LIKE '${POOL}'" "$POOL" -- \
  "ALTER COMPUTE POOL ${POOL} STOP ALL; DROP COMPUTE POOL IF EXISTS ${POOL}" drop_pool

# 5: service user (its PATs go with it), then the role
obj "user ${SVC_USER}" sql_exists "SHOW USERS LIKE '${SVC_USER}'" "$SVC_USER" -- \
  "DROP USER IF EXISTS ${SVC_USER} (removes its PATs)" drop_sql "DROP USER IF EXISTS ${SVC_USER}"
obj "role ${ROLE}" sql_exists "SHOW ROLES LIKE '${ROLE}'" "$ROLE" -- \
  "save its grants to ${GRANTS_FILE#"$ROOT"/}, then DROP ROLE IF EXISTS ${ROLE}" drop_role

# 6: database last (image repo, secrets, SF_EGRESS network rule)
obj "database ${DB}" sql_exists "SHOW DATABASES LIKE '${DB}'" "$DB" -- \
  "DROP DATABASE IF EXISTS ${DB} (image repo, secrets, network rule)" drop_sql "DROP DATABASE IF EXISTS ${DB}"

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
info "Left the org visual, Fabric reports, Entra apps, External OAuth integrations and Cortex agents in place."
[[ ! -f "$GRANTS_FILE" ]] || info "Role grants backup: ${GRANTS_FILE#"$ROOT"/} (replay with scripts/role-grants.sh replay --host powerbi)"
