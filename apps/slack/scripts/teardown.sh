#!/usr/bin/env bash
# Remove the Slack install. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/slack/scripts/teardown.sh [plan|down] [--yes] [--keep-worker] [--drop-ingress-policy] [-c <conn>]
#   --keep-worker          leave the Cloudflare Worker and its KV namespace in place
#   --drop-ingress-policy  also drop AGENTS_SLACK_INGRESS_POLICY (off by default). It is unset first only from
#                          AGENTS_SLACK_* users whose own policy it is; any other attachment is reported and left.
#
# Objects, in drop order: Worker agents-embed-slack, KV namespace SLACK_KV_NAMESPACE_ID (found by id), service
# AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK, compute pool AGENTS_SLACK_APP_POOL, EAI AGENTS_SLACK_EAI, network
# rules SF_EGRESS/SLACK_EGRESS, integration AGENTS_SLACK_OAUTH, database AGENTS_SLACK_APP_DB, user
# AGENTS_SLACK_SVC, network policy AGENTS_SLACK_INGRESS_POLICY (only with the flag), role AGENTS_SLACK_USER. Before
# the role is dropped its grants (agent, warehouse and data grants outside AGENTS_SLACK_APP_DB) are saved to
# apps/slack/.teardown/AGENTS_SLACK_USER.sql; replay them after the re-install with
# bash scripts/role-grants.sh replay --host slack. `down` needs --yes and checks the account first. Every step is
# idempotent; a failed step is reported, the rest still run, and the script exits non-zero at the end. The
# Slack app itself is left in place.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/guard.sh
source "$ROOT/scripts/lib/guard.sh"
# shellcheck source=../../../scripts/lib/policy-detach.sh
source "$ROOT/scripts/lib/policy-detach.sh"
# shellcheck source=../../../scripts/lib/role-grants.sh
source "$ROOT/scripts/lib/role-grants.sh"

CMD="plan"; YES=0; KEEP_WORKER=0; DO_POLICY=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    plan|down) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --drop-ingress-policy) DO_POLICY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"

ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
[[ -f "$ENV_FILE" ]] || ENV_FILE=/dev/null
EDGE_DIR="$ROOT/packages/slack-edge"
DB=AGENTS_SLACK_APP_DB
SERVICE="${DB}.PUBLIC.AGENTS_SLACK"
POOL=AGENTS_SLACK_APP_POOL
EAI=AGENTS_SLACK_EAI
OAUTH_INT=AGENTS_SLACK_OAUTH
SVC_USER=AGENTS_SLACK_SVC
ROLE=AGENTS_SLACK_USER
POLICY=AGENTS_SLACK_INGRESS_POLICY
POLICY_USER_PREFIX=AGENTS_SLACK_
TEARDOWN_DIR="${TEARDOWN_DIR:-$ROOT/apps/slack/.teardown}"
WORKER="$(envval EDGE_WORKER_NAME 2>/dev/null || true)"; WORKER="${WORKER:-agents-embed-slack}"
[[ "$WORKER" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || die "EDGE_WORKER_NAME \"${WORKER}\" is not a valid Worker name"
KV_ID="$(envval SLACK_KV_NAMESPACE_ID 2>/dev/null || true)"
[[ "$KV_ID" != REPLACE_* ]] || KV_ID=""
[[ -z "$KV_ID" || "$KV_ID" =~ ^[0-9a-f]{32}$ ]] || die "SLACK_KV_NAMESPACE_ID is not a 32-hex namespace id"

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
  [[ "$state" == exists ]] || return 0
  step "$label"
  if "${act[@]}"; then return 0; fi
  warn "failed: $desc"
  FAILED=$((FAILED + 1))
}

drop_sql() { snow_sql -q "$1"; }

require_account_match "$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"

# 1-2: Cloudflare
if [[ "$KEEP_WORKER" == 0 ]]; then
  worker_exists_here() { (cd "$EDGE_DIR" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  # Cloudflare 10090 ("This Worker does not exist") means already absent: the probe can race a delete.
  obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1" && { out="$(npx wrangler delete --name "$2" --force 2>&1)" && { echo "$out"; exit 0; }; echo "$out"; grep -q "code: 10090" <<<"$out"; }' _ "$EDGE_DIR" "$WORKER"
  if [[ -n "$KV_ID" ]]; then
    kv_exists() { (cd "$EDGE_DIR" && npx wrangler kv namespace list 2>/dev/null) | grep -q -- "$KV_ID"; }
    obj "kv namespace ${KV_ID}" kv_exists -- "wrangler kv namespace delete --namespace-id ${KV_ID}" \
      bash -c 'cd "$1" && npx wrangler kv namespace delete --namespace-id "$2" --skip-confirmation' _ "$EDGE_DIR" "$KV_ID"
  fi
fi

# 3-4: service, then the pool it ran on
obj "service ${SERVICE}" sql_exists "SHOW SERVICES LIKE 'AGENTS_SLACK' IN SCHEMA ${DB}.PUBLIC" AGENTS_SLACK -- \
  "DROP SERVICE IF EXISTS ${SERVICE}" drop_sql "DROP SERVICE IF EXISTS ${SERVICE}"
drop_pool() { snow_sql -q "ALTER COMPUTE POOL IF EXISTS ${POOL} STOP ALL" && snow_sql -q "DROP COMPUTE POOL IF EXISTS ${POOL}"; }
obj "compute pool ${POOL}" sql_exists "SHOW COMPUTE POOLS LIKE '${POOL}'" "$POOL" -- \
  "ALTER COMPUTE POOL ${POOL} STOP ALL; DROP COMPUTE POOL IF EXISTS ${POOL}" drop_pool

# 5-6: egress
obj "integration ${EAI}" sql_exists "SHOW EXTERNAL ACCESS INTEGRATIONS LIKE '${EAI}'" "$EAI" -- \
  "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS ${EAI}" drop_sql "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS ${EAI}"
for rule in SF_EGRESS SLACK_EGRESS; do
  obj "network rule ${DB}.PUBLIC.${rule}" sql_exists "SHOW NETWORK RULES LIKE '${rule}' IN SCHEMA ${DB}.PUBLIC" "$rule" -- \
    "DROP NETWORK RULE IF EXISTS ${DB}.PUBLIC.${rule}" drop_sql "DROP NETWORK RULE IF EXISTS ${DB}.PUBLIC.${rule}"
done

# 7: OAuth client
obj "integration ${OAUTH_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${OAUTH_INT}'" "$OAUTH_INT" -- \
  "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}"

# 8: database (image repo, secrets, state table)
obj "database ${DB}" sql_exists "SHOW DATABASES LIKE '${DB}'" "$DB" -- \
  "DROP DATABASE IF EXISTS ${DB}" drop_sql "DROP DATABASE IF EXISTS ${DB}"

# 9: principal (dropping the user also removes its PATs)
obj "user ${SVC_USER}" sql_exists "SHOW USERS LIKE '${SVC_USER}'" "$SVC_USER" -- \
  "DROP USER IF EXISTS ${SVC_USER}" drop_sql "DROP USER IF EXISTS ${SVC_USER}"
# 10: the ingress policy. Dropping the user above detaches it; any other user still carrying it is unset only when it
# is an AGENTS_SLACK_* user whose own policy it is (an e2e user's own policy stays), anything else is refused.
if (( DO_POLICY )); then
  obj "network policy ${POLICY}" sql_exists "SHOW NETWORK POLICIES" "$POLICY" -- \
    "DROP NETWORK POLICY IF EXISTS ${POLICY} (unset first from ${POLICY_USER_PREFIX}* users that carry it)" \
    detach_and_drop_policy "$POLICY" "$POLICY_USER_PREFIX"
elif [[ "$CMD" == plan ]]; then
  printf '%-8s %s\n         -> %s\n' kept "network policy ${POLICY}" "pass --drop-ingress-policy to drop it"
fi

# 11: the role, after backing up its grants (the manual agent and data grants); no backup, no drop.
drop_role() {
  save_role_grants "$ROLE" "$TEARDOWN_DIR/$ROLE.sql" "$DB" || { warn "could not back up the grants of $ROLE; not dropping it"; return 1; }
  drop_sql "DROP ROLE IF EXISTS ${ROLE}"
}
obj "role ${ROLE}" sql_exists "SHOW ROLES LIKE '${ROLE}'" "$ROLE" -- \
  "save its grants to ${TEARDOWN_DIR#"$ROOT"/}/${ROLE}.sql, then DROP ROLE IF EXISTS ${ROLE}" drop_role

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist. Re-run with: down --yes"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
info "Left the Slack app in place$( (( DO_POLICY )) || echo " and ${POLICY}" ); delete the app at api.slack.com/apps"
if [[ -f "$TEARDOWN_DIR/$ROLE.sql" ]]; then
  info "Role grants saved in ${TEARDOWN_DIR#"$ROOT"/}/; after the re-install: bash scripts/role-grants.sh replay --host slack"
fi
