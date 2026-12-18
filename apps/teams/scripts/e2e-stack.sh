#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Build or remove a throwaway Teams stack (Path A, public mode) for one e2e run.
#   bash apps/teams/scripts/e2e-stack.sh <run> [plan|up|down|status] [--yes] [-c <conn>]
#
# plan (default) prints what `up` would create and changes nothing. `up` and `down` need --yes.
# up creates, all suffixed with the run id: schema CONFIG_E2E_<RUN> with the 12 secrets, an EAI on the shared
# network rule, service AGENTS_TEAMS_E2E_<RUN> in the shared pool, a role-restricted PAT on the PAT user, the
# Worker agents-teams-e2e-<run>, the Entra identifier URI api://<host>/<app>, the bot agents-teams-bot-e2e-<run>,
# and the overlay apps/teams/.env.e2e.<run>. Each object is recorded in apps/teams/.e2e/<run>.manifest.
# down delegates to teardown.sh. Shared prerequisites (DB, pool, image repo, SVC user, CORTEX_TEAMS_OAUTH,
# resource group) are reused and never dropped.
#
# Needs in apps/teams/.env (or the environment): the usual Path A keys plus the dedicated e2e Entra app,
# E2E_ENTRA_APP_ID and E2E_ENTRA_APP_SECRET (one app serves as bot and OBO app; never the long-lived dev app),
# and az logged in to AZURE_TENANT_ID. Secret values are never printed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
source "$ROOT/scripts/lib/manifest.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/names.sh"
SH="$ROOT/apps/teams/scripts"

RUN=""; CMD="plan"; YES=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    plan|up|down|status) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown argument: $1" ;;
    *) [[ -z "$RUN" ]] || die "only one run id allowed"; RUN="$1"; shift ;;
  esac
done
[[ -n "$RUN" ]] || die "usage: e2e-stack.sh <run> [plan|up|down|status] [--yes]"
require_run_id "$RUN"
derive_e2e_names "$RUN"
require_e2e_name "$AGENT_FQN" "$SERVICE" "$SECRET_SCHEMA" "$EAI" "$PAT_NAME" "$WORKER" "$BOT_RESOURCE"
require_not_protected "${SERVICE##*.}" "$SECRET_SCHEMA" "$EAI" "$PAT_NAME" "$WORKER" "$BOT_RESOURCE"

CONN_ARGS=(); [[ -n "$CONN" ]] && CONN_ARGS=(-c "$CONN")
BASE_ENV="$ROOT/apps/teams/.env"
if [[ "$CMD" == down ]]; then
  [[ "$YES" == 1 ]] || die "down removes live resources; re-run with --yes"
  exec bash "$SH/teardown.sh" "$RUN" down --yes ${CONN_ARGS[@]+"${CONN_ARGS[@]}"}
fi
if [[ "$CMD" == status ]]; then
  exec bash "$SH/teardown.sh" "$RUN" plan ${CONN_ARGS[@]+"${CONN_ARGS[@]}"}
fi

[[ -f "$BASE_ENV" ]] || die "no apps/teams/.env found"
ENV_FILE="$BASE_ENV"
SYSTEM_ACCOUNT="$(envval SNOWFLAKE_ACCOUNT)"
TENANT="$(envval AZURE_TENANT_ID)"
BASE_HOST="$(envval TAB_BASE_HOST)"; BASE_HOST="${BASE_HOST#https://}"; BASE_HOST="${BASE_HOST%%/*}"
PAT_USER="$(envval SNOWFLAKE_USER)"
APP_ID="${E2E_ENTRA_APP_ID:-$(envval E2E_ENTRA_APP_ID)}"
APP_SECRET="${E2E_ENTRA_APP_SECRET:-$(envval E2E_ENTRA_APP_SECRET)}"
[[ "$BASE_HOST" == *.*.workers.dev ]] || die "TAB_BASE_HOST must be a <worker>.<subdomain>.workers.dev host to derive the run's host"
HOST="${WORKER}.${BASE_HOST#*.}"

if [[ "$CMD" == plan ]]; then
  cat <<PLAN
run ${RUN} (account ${SYSTEM_ACCOUNT:-<unset>}, host ${HOST})
  1 schema ${DB}.${SECRET_SCHEMA} with the 12 secrets, read grants to AGENTS_TEAMS_USER and SYSADMIN
  2 external access integration ${EAI} on ${DB}.PUBLIC.MSFT_EGRESS
  3 service ${SERVICE} in AGENTS_TEAMS_APP_POOL (image :latest, CORS https://${HOST})
  4 PAT ${PAT_NAME} on ${PAT_USER:-<SNOWFLAKE_USER>}, ROLE_RESTRICTION AGENTS_TEAMS_USER, 1 day
  5 Entra identifier URI api://${HOST}/${APP_ID:-<E2E_ENTRA_APP_ID>} added to the e2e app
  6 set-edge-secrets.sh --create, deploy-tab.sh --create for Worker ${WORKER}
  7 create-bot.sh --apply for bot ${BOT_RESOURCE}, endpoint https://${HOST}/api/bot/messages
  8 overlay ${OUT_ENV#"$ROOT"/}
  0 per-run agent ${AGENT_FQN} (copy of the Superstore agent), set as DEFAULT_AGENT_FQN and the only AGENT_ALLOW_LIST entry
Missing prerequisites: $( [[ -n "$APP_ID" && -n "$APP_SECRET" ]] || printf 'E2E_ENTRA_APP_ID/E2E_ENTRA_APP_SECRET ' ; [[ -n "$TENANT" ]] || printf 'AZURE_TENANT_ID '; true)
PLAN
  exit 0
fi

# ---- up ----
[[ "$YES" == 1 ]] || die "up creates live Snowflake, Cloudflare and Entra objects; review plan, then re-run with --yes"
command -v snow >/dev/null && command -v az >/dev/null && command -v python3 >/dev/null || die "snow, az and python3 are required"
[[ -n "$APP_ID" && -n "$APP_SECRET" ]] || die "E2E_ENTRA_APP_ID and E2E_ENTRA_APP_SECRET are required (dedicated e2e Entra app; see header)"
[[ "$APP_ID" != "$(envval BOT_APP_ID)" ]] || die "E2E_ENTRA_APP_ID must not be the long-lived BOT_APP_ID"
[[ -n "$PAT_USER" && "$PAT_USER" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] || die "SNOWFLAKE_USER must be an unquoted identifier"
[[ "$(az account show --query tenantId -o tsv 2>/dev/null)" == "$TENANT" ]] || die "az is not logged in to AZURE_TENANT_ID; run: az login --tenant ${TENANT}"
require_account_match "$SYSTEM_ACCOUNT"
[[ ! -e "$OUT_ENV" ]] || die "$OUT_ENV exists: run is already up (use teardown.sh ${RUN} down --yes first)"

mkdir -p "$(dirname "$MANIFEST_FILE")"
TMP=""
fail_hint() { warn "up failed; remove what was made with: bash apps/teams/scripts/teardown.sh ${RUN} down --yes"; }
trap 'rc=$?; [[ -z "$TMP" ]] || rm -f "$TMP"; [[ $rc == 0 ]] || fail_hint' EXIT

S() { local v="${1//\'/\'\'}"; printf "'%s'" "$v"; }

step "schema, secrets, EAI, service"
SCOPE_ROLE="$(envval SNOWFLAKE_OAUTH_ROLE)"; ENTRA_SNOW="$(envval SNOWFLAKE_ENTRA_APP_ID)"
if [[ -n "$SCOPE_ROLE" ]]; then SCOPE="api://${ENTRA_SNOW}/session:role:${SCOPE_ROLE}"; else SCOPE="api://${ENTRA_SNOW}/session:role-any"; fi
TEAMS_APP_UUID="$(uuidgen | tr 'A-Z' 'a-z')"
declare -a KEYS=(BOT_APP_ID BOT_APP_SECRET OBO_CLIENT_ID OBO_CLIENT_SECRET DEFAULT_AGENT_FQN TEAMS_APP_ID AGENT_ALLOW_LIST AZURE_TENANT_ID SNOWFLAKE_SCOPE APPS_API_HOST ALLOWED_ORIGINS)
declare -A VAL=(
  [BOT_APP_ID]="$APP_ID" [BOT_APP_SECRET]="$APP_SECRET" [OBO_CLIENT_ID]="$APP_ID" [OBO_CLIENT_SECRET]="$APP_SECRET"
  [DEFAULT_AGENT_FQN]="" [TEAMS_APP_ID]="$TEAMS_APP_UUID" [AGENT_ALLOW_LIST]=""
  [AZURE_TENANT_ID]="$TENANT" [SNOWFLAKE_SCOPE]="$SCOPE" [APPS_API_HOST]="$(envval APPS_API_HOST)" [ALLOWED_ORIGINS]="https://${HOST}"
)

step "per-run agent ${AGENT_FQN}"
bash "$ROOT/scripts/e2e/e2e-agent.sh" "$RUN" up --host teams --roles AGENTS_TEAMS_USER ${CONN_ARGS[@]+"${CONN_ARGS[@]}"}
manifest_add agent "$AGENT_FQN" snowflake
VAL[DEFAULT_AGENT_FQN]="$AGENT_FQN"
VAL[AGENT_ALLOW_LIST]="[{\"fqn\":\"${AGENT_FQN}\",\"displayName\":\"E2E agent\"}]"
umask 077
run_sql() { snow_sql -q "$1" >/dev/null; }
run_sql "CREATE SCHEMA ${DB}.${SECRET_SCHEMA}"; manifest_add schema "${DB}.${SECRET_SCHEMA}" snowflake
TMP="$(mktemp)"
{
  for k in "${KEYS[@]}"; do
    echo "CREATE SECRET ${DB}.${SECRET_SCHEMA}.${k} TYPE = GENERIC_STRING SECRET_STRING = $(S "${VAL[$k]}");"
  done
  echo "CREATE SECRET ${DB}.${SECRET_SCHEMA}.SNOWFLAKE_ACCOUNT_NAME TYPE = GENERIC_STRING SECRET_STRING = '$(snow_sql --format json -q "SELECT CURRENT_ACCOUNT_NAME() AS N" | python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["N"])')';"
  for k in "${KEYS[@]}" SNOWFLAKE_ACCOUNT_NAME; do
    echo "GRANT READ ON SECRET ${DB}.${SECRET_SCHEMA}.${k} TO ROLE SYSADMIN;"
  done
  echo "GRANT USAGE ON SCHEMA ${DB}.${SECRET_SCHEMA} TO ROLE SYSADMIN;"
  echo "GRANT USAGE ON SCHEMA ${DB}.${SECRET_SCHEMA} TO ROLE AGENTS_TEAMS_USER;"
} > "$TMP"
snow_sql --silent -f "$TMP" >/dev/null; rm -f "$TMP"; TMP=""

run_sql "CREATE EXTERNAL ACCESS INTEGRATION ${EAI} ALLOWED_NETWORK_RULES = (${DB}.PUBLIC.MSFT_EGRESS) ENABLED = TRUE"
manifest_add eai "$EAI" snowflake
run_sql "GRANT USAGE ON INTEGRATION ${EAI} TO ROLE SYSADMIN"

SPEC_SECRETS=""
for k in "${KEYS[@]}" SNOWFLAKE_ACCOUNT_NAME; do
  env_name="$k"; [[ "$k" == SNOWFLAKE_ACCOUNT_NAME ]] && env_name=SNOWFLAKE_ACCOUNT
  SPEC_SECRETS+="        - snowflakeSecret:
            objectName: ${DB}.${SECRET_SCHEMA}.${k}
          secretKeyRef: secret_string
          envVarName: ${env_name}
"
done
TMP="$(mktemp)"
python3 - "$SH/create-dev-service.sql" "$SERVICE" "$EAI" "$HOST" "$SPEC_SECRETS" > "$TMP" <<'PY'
import re, sys
sql, service, eai, host, secrets = sys.argv[1:6]
t = open(sql).read()
spec = t[t.index("  IN COMPUTE POOL"):t.index("$$;") + 3]
spec = spec.replace("AGENTS_TEAMS_EAI", eai).replace("REPLACE_WITH_TAB_BASE_HOST", host)
spec = re.sub(r"(      secrets:\n)(?:        - snowflakeSecret:.*?\n)+?(?=      resources:)", lambda m: m.group(1) + secrets, spec, flags=re.S)
print("USE ROLE SYSADMIN;")
print("CREATE SERVICE " + service + "\n" + spec)
print("GRANT SERVICE ROLE " + service + "!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_TEAMS_USER;")
PY
grep -q "$SECRET_SCHEMA" "$TMP" || die "service SQL was not rewritten for ${SECRET_SCHEMA}"
snow_sql --silent -f "$TMP" >/dev/null; rm -f "$TMP"; TMP=""
manifest_add service "$SERVICE" snowflake
run_sql "GRANT SERVICE ROLE ${SERVICE}!ALL_ENDPOINTS_USAGE TO USER ${PAT_USER}"

step "wait for READY"
ST=""
for _ in $(seq 1 60); do
  ST="$(snow_sql --silent --format json -q "SELECT SYSTEM\$GET_SERVICE_STATUS('${SERVICE}')" 2>/dev/null \
    | python3 -c "import sys,json;d=json.load(sys.stdin);print(json.loads(list(d[0].values())[0])[0]['status'])" 2>/dev/null || true)"
  [[ "$ST" == READY ]] && break
  sleep 10
done
[[ "$ST" == READY ]] || die "service ${SERVICE} not READY (status ${ST:-unknown})"
INGRESS="$(snow_sql --silent --format json -q "SHOW ENDPOINTS IN SERVICE ${SERVICE}" | python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["ingress_url"])')"
[[ -n "$INGRESS" ]] || die "no ingress_url for ${SERVICE}"

step "PAT"
PAT="$(snow_sql --silent --format json -q "ALTER USER ${PAT_USER} ADD PROGRAMMATIC ACCESS TOKEN ${PAT_NAME} ROLE_RESTRICTION = 'AGENTS_TEAMS_USER' DAYS_TO_EXPIRY = 1" \
  | python3 -c 'import sys,json;d=json.load(sys.stdin)[0];print(d.get("token_secret",""))')"
[[ -n "$PAT" ]] || die "PAT mint returned no token_secret"
manifest_add pat "$PAT_NAME" snowflake

step "overlay"
umask 077
python3 - "$BASE_ENV" "$OUT_ENV" <<PY
import sys
src, dst = sys.argv[1:3]
drop = {"EDGE_SESSION_SECRET","BOT_LINK_SECRET","BOT_LINKS_KV_ID","EDGE_CUSTOM_DOMAIN","TEAMS_APP_ID","BOT_NAME"}
over = {
  "TAB_BASE_HOST": "${HOST}", "EDGE_WORKER_NAME": "${WORKER}", "SNOWFLAKE_PAT": """${PAT}""",
  "SPCS_INGRESS_HOST": "${INGRESS}", "BOT_APP_ID": "${APP_ID}", "BOT_APP_SECRET": """${APP_SECRET}""",
  "OBO_CLIENT_ID": "${APP_ID}", "OBO_CLIENT_SECRET": """${APP_SECRET}""", "BOT_NAME": "${BOT_RESOURCE}",
  "TEAMS_APP_ID": "${TEAMS_APP_UUID}", "NETWORK_MODE": "public",
  "DEFAULT_AGENT_FQN": "${AGENT_FQN}", "AGENT_ALLOW_LIST": """${VAL[AGENT_ALLOW_LIST]}""",
}
seen = set(); out = []
for line in open(src).read().splitlines():
    k = line.split("=", 1)[0].strip()
    if "=" in line and not line.lstrip().startswith("#"):
        if k in drop and k not in over: continue
        if k in over: out.append(f"{k}={over[k]}"); seen.add(k); continue
    out.append(line)
for k, v in over.items():
    if k not in seen: out.append(f"{k}={v}")
open(dst, "w").write("\n".join(out) + "\n")
PY
manifest_add overlay "$OUT_ENV" local
export ENV_FILE="$OUT_ENV"

step "Entra identifier URI"
EXISTING="$(az ad app show --id "$APP_ID" --query identifierUris -o json)"
URIS="$(python3 -c "import json,sys;u=json.loads(sys.argv[1]);n='api://${HOST}/${APP_ID}'
if n not in u:u.append(n)
print(' '.join(u))" "$EXISTING")"
# shellcheck disable=SC2086
az ad app update --id "$APP_ID" --identifier-uris $URIS >/dev/null
manifest_add entra-uri "api://${HOST}/${APP_ID}" entra

step "edge Worker"
bash "$SH/set-edge-secrets.sh" --create
manifest_add worker "$WORKER" cloudflare
bash "$SH/deploy-tab.sh" --public --create

step "bot"
bash "$SH/create-bot.sh" --apply --bot-name "$BOT_RESOURCE"
manifest_add bot "$BOT_RESOURCE" azure

info "run ${RUN} is up at https://${HOST}; overlay ${OUT_ENV#"$ROOT"/}"
info "next: bash apps/teams/scripts/smoke-test.sh (ENV_FILE=${OUT_ENV#"$ROOT"/} SERVICE=${SERVICE})"
