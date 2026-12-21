#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Remove a Teams e2e stack. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/teams/scripts/teardown.sh <run> [plan|down] [--yes] [--keep-worker] [--app] [--verify] [-c <conn>]
#   <run>          the id of the stack made for that run (1-8 lowercase letters or digits)
#   --keep-worker  leave the Cloudflare Worker in place
#   --app          also run `snow app teardown` on this run's own application (never the package or listing)
#   --verify       plan only: exit 1 when any object still exists (used after `down`)
#
# `down` needs --yes. Every step is idempotent; a failed step is reported, the rest still run, and the script
# exits non-zero at the end. Only objects derived from the run id are touched. The long-lived stack, the
# resource group, the Entra apps, the pool, AGENTS_TEAMS_SVC and CORTEX_TEAMS_OAUTH are never removed. The run's
# network policy is unset from AGENTS_TEAMS_* and TEAMS_E2E_* users before the DROP; any other user that carries
# it is reported and left alone. For the long-lived stack use the teams-teardown skill's runbook.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$ROOT/scripts/lib/policy-detach.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/names.sh"

RUN=""; CMD="plan"; YES=0; KEEP_WORKER=0; APP=0; VERIFY=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    plan|down) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    --keep-worker) KEEP_WORKER=1; shift ;;
    --app) APP=1; shift ;;
    --verify) VERIFY=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '4,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown argument: $1" ;;
    *) [[ -z "$RUN" ]] || die "only one run id allowed"; RUN="$1"; shift ;;
  esac
done
[[ -n "$RUN" ]] || die "usage: teardown.sh <run> [plan|down] [--yes]"
require_run_id "$RUN"
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

derive_e2e_names "$RUN"
require_e2e_name "$SERVICE" "$SECRET_SCHEMA" "$EAI" "$INGRESS_POLICY" "$OAUTH_INT" "$APP_NAME" "$WORKER" "$BOT_RESOURCE"
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$EAI" "$INGRESS_POLICY" "$OAUTH_INT" "$APP_NAME" "$WORKER" "$BOT_RESOURCE"

BASE_ENV="${ENV_FILE:-$ROOT/apps/teams/.env}"
[[ -f "$BASE_ENV" ]] && ENV_FILE="$BASE_ENV" || ENV_FILE=/dev/null
TEAMS_TOKEN="$(envval TEAMS_TOKEN 2>/dev/null || true)"
# The sideload id comes from the run's overlay only: the base .env holds the long-lived dev app's id.
TEAMS_APP_ID=""
[[ ! -f "$OUT_ENV" ]] || TEAMS_APP_ID="$(ENV_FILE="$OUT_ENV" envval TEAMS_APP_ID 2>/dev/null || true)"
SVC_USER="$(envval SNOWFLAKE_USER 2>/dev/null || true)"
SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT 2>/dev/null || true)"

FAILED=0
LEFT=0

sql_exists() { snow_sql --format json -q "$1" 2>/dev/null | grep -qi -- "\"$2\""; }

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
# Users whose network policy this teardown may unset: the Teams service and e2e users only.
POLICY_USER_PREFIXES=(AGENTS_TEAMS_ TEAMS_E2E_)

require_account_match "$SYSTEM_ACCOUNT"

ENT_URL="https://teams.cloud.microsoft/api/mt/emea/beta/users/apps/entitlements"
ent_id() {
  [[ -n "$TEAMS_APP_ID" && -n "$TEAMS_TOKEN" ]] || return 1
  curl -fsS "$ENT_URL" -H "Authorization: Bearer ${TEAMS_TOKEN}" -H 'content-type: application/json' \
    -H 'x-ms-client-type: web' -H 'x-ringoverride: general' 2>/dev/null \
    | python3 -c 'import json,sys
for e in json.load(sys.stdin).get("value", []):
    if e.get("externalId") == sys.argv[1]: print(e["id"]); break' "$TEAMS_APP_ID"
}
sideload_exists() { [[ -n "$(ent_id)" ]]; }
sideload_delete() {
  local id; id="$(ent_id)"; [[ -n "$id" ]] || return 0
  curl -fsS -X DELETE "${ENT_URL}/${id}" -H "Authorization: Bearer ${TEAMS_TOKEN}" -H 'content-type: application/json' \
    -H 'x-ms-client-type: web' -H 'x-ringoverride: general' >/dev/null
}

bot_exists() { [[ -n "$(az resource list --resource-type Microsoft.BotService/botServices --query "[?name=='${BOT_RESOURCE}'].resourceGroup" -o tsv 2>/dev/null)" ]]; }
bot_delete() {
  local rg; rg="$(az resource list --resource-type Microsoft.BotService/botServices --query "[?name=='${BOT_RESOURCE}'].resourceGroup" -o tsv 2>/dev/null)"
  [[ -n "$rg" ]] || return 0
  az bot delete --name "$BOT_RESOURCE" --resource-group "$rg"
}

worker_exists_here() { (cd "$ROOT/packages/teams-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }

pat_exists() { [[ -n "$SVC_USER" ]] && sql_exists "SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER ${SVC_USER}" "$PAT_NAME"; }
pat_remove() { drop_sql "ALTER USER IF EXISTS ${SVC_USER} REMOVE PROGRAMMATIC ACCESS TOKEN ${PAT_NAME}"; }

# 1: Teams sideload (only when the run has its own app id; the shared TEAMS_APP_ID is the dev app's)
if [[ -n "$TEAMS_APP_ID" ]]; then
  obj "teams sideload ${TEAMS_APP_ID}" sideload_exists -- "DELETE entitlements/<id> (needs a fresh TEAMS_TOKEN)" sideload_delete
fi
# 2: Azure Bot (the resource group stays)
obj "azure bot ${BOT_RESOURCE}" bot_exists -- "az bot delete --name ${BOT_RESOURCE} (resource group kept)" bot_delete
# 3: Worker
if [[ "$KEEP_WORKER" == 0 ]]; then
  # Cloudflare 10090 ("This Worker does not exist") means already absent: the probe can race a delete.
  obj "worker ${WORKER}" worker_exists_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1/packages/teams-edge" && { out="$(npx wrangler delete --name "$2" --force 2>&1)" && { echo "$out"; exit 0; }; echo "$out"; grep -q "code: 10090" <<<"$out"; }' _ "$ROOT" "$WORKER"
fi
# 3b: native app (own app only)
if [[ "$APP" == 1 ]]; then
  obj "application ${APP_NAME}" sql_exists "SHOW APPLICATIONS LIKE '${APP_NAME}'" "$APP_NAME" -- \
    "DROP APPLICATION IF EXISTS ${APP_NAME} CASCADE" drop_sql "DROP APPLICATION IF EXISTS ${APP_NAME} CASCADE"
fi
# 3c: the run's Cortex agent (a copy; the shared agent, MCP server and skill stage are never touched)
require_e2e_name "$AGENT_FQN"
obj "agent ${AGENT_FQN}" sql_exists "SHOW AGENTS LIKE '${AGENT_FQN##*.}' IN SCHEMA ${AGENT_FQN%.*}" "${AGENT_FQN##*.}" -- \
  "DROP AGENT IF EXISTS ${AGENT_FQN}" drop_sql "DROP AGENT IF EXISTS ${AGENT_FQN}"
# 4: service
obj "service ${SERVICE}" sql_exists "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${DB}.PUBLIC" "${SERVICE##*.}" -- \
  "DROP SERVICE IF EXISTS ${SERVICE}" drop_sql "DROP SERVICE IF EXISTS ${SERVICE}"
# 5: EAI, policy, integration
obj "eai ${EAI}" sql_exists "SHOW EXTERNAL ACCESS INTEGRATIONS LIKE '${EAI}'" "$EAI" -- \
  "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS ${EAI}" drop_sql "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS ${EAI}"
obj "integration ${OAUTH_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${OAUTH_INT}'" "$OAUTH_INT" -- \
  "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${OAUTH_INT}"
# The run policy may still be attached to a user: unset it from our users first (never anyone else's).
obj "network policy ${INGRESS_POLICY}" sql_exists "SHOW NETWORK POLICIES LIKE '${INGRESS_POLICY}'" "$INGRESS_POLICY" -- \
  "unset it from ${POLICY_USER_PREFIXES[*]}* users that carry it, then DROP NETWORK POLICY IF EXISTS ${INGRESS_POLICY}" \
  detach_and_drop_policy "$INGRESS_POLICY" "${POLICY_USER_PREFIXES[@]}"
# 6: the run's PAT (the PAT user stays)
obj "pat ${PAT_NAME}" pat_exists -- "ALTER USER ${SVC_USER:-<user>} REMOVE PROGRAMMATIC ACCESS TOKEN ${PAT_NAME}" pat_remove
# 7: secrets schema
obj "schema ${DB}.${SECRET_SCHEMA}" sql_exists "SHOW SCHEMAS LIKE '${SECRET_SCHEMA}' IN DATABASE ${DB}" "$SECRET_SCHEMA" -- \
  "DROP SCHEMA IF EXISTS ${DB}.${SECRET_SCHEMA} CASCADE" drop_sql "DROP SCHEMA IF EXISTS ${DB}.${SECRET_SCHEMA} CASCADE"
# 8: overlay and manifest
rm_local() { rm -f -- "$OUT_ENV" "$MANIFEST_FILE"; }
obj "overlay ${OUT_ENV#"$ROOT"/}" test -e "$OUT_ENV" -- "delete the overlay and the manifest" rm_local

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
info "Left the resource group, Entra apps, pool, AGENTS_TEAMS_SVC and CORTEX_TEAMS_OAUTH in place"
