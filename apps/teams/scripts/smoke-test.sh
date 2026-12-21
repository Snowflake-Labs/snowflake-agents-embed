#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# smoke-test.sh — read-only post-deploy checks for the Teams edge, SPCS service and manifest.
#
#   bash apps/teams/scripts/smoke-test.sh [-c <snow connection>]
#
# Checks that the hostname agrees everywhere it is stored (.env, live service CORS, Entra
# identifier URI, built manifest), that the edge answers the expected status codes, and that the
# service is READY. Anything that cannot be checked is reported SKIP, never ok. Exits 1 on FAIL.

set -uo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"
FAILS=0
ok()   { echo -e "  ${GREEN}ok${NC}    $*"; }
skip() { echo -e "  ${YELLOW}SKIP${NC}  $*"; }
fail() { echo -e "  ${RED}FAIL${NC}  $*"; FAILS=$((FAILS+1)); }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/teams/.env}"
SERVICE="${SERVICE:-AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS}"
[[ -f "$ENV_FILE" ]] || { echo "no apps/teams/.env found" >&2; exit 1; }
# shellcheck source=../../../scripts/lib/env.sh
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/env.sh"

CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

HOST="$(envval TAB_BASE_HOST)"; HOST="${HOST#https://}"; HOST="${HOST%%/*}"
[[ -n "$HOST" ]] || { echo "TAB_BASE_HOST is not set in apps/teams/.env" >&2; exit 1; }
OBO_CLIENT_ID="$(envval OBO_CLIENT_ID)"
# snow_sql: -c, else SNOWFLAKE_CONNECTION from the .env, else the snow default connection.
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"
echo "Host under test: ${HOST}"

echo "Edge"
status() { curl -s -o /dev/null -m 15 -w '%{http_code}' "$@" 2>/dev/null || echo 000; }
code="$(status -X POST "https://${HOST}/token/exchange" -H "Origin: https://${HOST}" -H 'Content-Type: application/json' -d '{}')"
[[ "$code" == 400 ]] && ok "POST /token/exchange with empty body -> 400" || fail "POST /token/exchange expected 400, got ${code}"
code="$(status -X POST "https://${HOST}/api/generate-title" -H "Origin: https://${HOST}" -H 'Content-Type: application/json' -d '{"firstMessage":"x"}')"
[[ "$code" == 401 ]] && ok "POST /api/generate-title without a session -> 401" || fail "POST /api/generate-title expected 401, got ${code}"
code="$(status "https://${HOST}/")"
[[ "$code" == 200 ]] && ok "GET / serves the tab -> 200" || fail "GET / expected 200, got ${code}"

echo "Service"
if command -v snow >/dev/null; then
  ST="$(snow_sql --silent --format json -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$SERVICE')" 2>/dev/null \
    | python3 -c "import sys,json;d=json.load(sys.stdin);print(json.loads(list(d[0].values())[0])[0]['status'])" 2>/dev/null || true)"
  [[ "$ST" == READY ]] && ok "service status READY" || fail "service status is '${ST:-unreadable}', expected READY"
  SPEC="$(snow_sql --silent --format json -q "DESCRIBE SERVICE $SERVICE" 2>/dev/null \
    | python3 -c "import sys,json;print(json.load(sys.stdin)[0]['spec'])" 2>/dev/null || true)"
  if [[ -z "$SPEC" ]]; then skip "could not read the live service spec"
  elif grep -q "https://${HOST}\"" <<<"$SPEC"; then ok "live spec CORS origin is https://${HOST}"
  else fail "live spec Access-Control-Allow-Origin does not contain https://${HOST} (run deploy-spcs.sh)"; fi
  PAT_USER="$(envval SNOWFLAKE_USER)"
  if [[ "$PAT_USER" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]]; then
    POL="$(snow_sql --silent --format json -q "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER ${PAT_USER}" 2>/dev/null \
      | python3 -c "import sys,json;d=json.load(sys.stdin)[0];print(d['level']+' '+d['value'])" 2>/dev/null || true)"
    case "$POL" in
      USER\ ?*) ok "PAT user ${PAT_USER} has its own network policy (${POL#USER })" ;;
      "") skip "could not read the network policy of ${PAT_USER} (privileges?)" ;;
      *) fail "PAT user ${PAT_USER} has no user-level network policy, so Cloudflare egress is blocked by any account policy (390422 'IP/Token ... not allowed'); run set-svc-network-policy.sh --apply" ;;
    esac
  else
    skip "SNOWFLAKE_USER not set: PAT user network policy not checked"
  fi
else
  skip "snow not installed: service status and CORS not checked"
fi

echo "Entra"
# az reads only its signed-in tenant: in another tenant the apps and bot look missing, so skip, never fail.
AZ_OK=""
if command -v az >/dev/null; then
  AZ_TENANT="$(az account show --query tenantId -o tsv 2>/dev/null || true)"
  WANT_TENANT="$(envval AZURE_TENANT_ID)"
  if [[ -z "$AZ_TENANT" ]]; then skip "az not logged in: Entra and bot not checked (az login --tenant ${WANT_TENANT:-<AZURE_TENANT_ID>})"
  elif [[ -n "$WANT_TENANT" && "$(tr 'A-Z' 'a-z' <<<"$AZ_TENANT")" != "$(tr 'A-Z' 'a-z' <<<"$WANT_TENANT")" ]]; then
    skip "az is signed in to tenant ${AZ_TENANT}, not AZURE_TENANT_ID: Entra and bot not checked (az login --tenant ${WANT_TENANT})"
  else AZ_OK=1; fi
fi
if [[ -n "$AZ_OK" && -n "$OBO_CLIENT_ID" ]]; then
  URIS="$(az ad app show --id "$OBO_CLIENT_ID" --query 'identifierUris' -o tsv 2>/dev/null || true)"
  if [[ -z "$URIS" ]]; then skip "app not readable by az (a Graph token revoked by CAE (TokenIssuedBeforeRevocationTimestamp) needs az login --tenant <AZURE_TENANT_ID> --scope https://graph.microsoft.com//.default)"
  elif grep -qx "api://${HOST}/${OBO_CLIENT_ID}" <<<"$URIS"; then ok "identifier URI api://${HOST}/${OBO_CLIENT_ID}"
  else fail "Entra identifier URIs do not include api://${HOST}/${OBO_CLIENT_ID}"; fi
  SNOW_APP="$(envval SNOWFLAKE_ENTRA_APP_ID)"
  if [[ -n "$SNOW_APP" ]]; then
    TV="$(az ad app show --id "$SNOW_APP" --query 'api.requestedAccessTokenVersion' -o tsv 2>/dev/null || true)"
    UPN="$(az ad app show --id "$SNOW_APP" --query 'optionalClaims.accessToken[].name' -o tsv 2>/dev/null || true)"
    if [[ -z "$TV" ]]; then skip "could not read the Snowflake Entra app token version"
    elif [[ "$TV" == 2 ]]; then ok "Snowflake Entra app issues v2 tokens"
    else fail "Snowflake Entra app requestedAccessTokenVersion is ${TV}, expected 2 (az ad app update --id ${SNOW_APP} --requested-access-token-version 2)"; fi
    if [[ -z "$TV" ]]; then skip "could not read the Snowflake Entra app optional claims"
    elif grep -qx upn <<<"$UPN"; then ok "Snowflake Entra app has the upn optional claim"
    else fail "Snowflake Entra app lacks the upn optional claim (docs/teams/teams-install.md step 6a)"; fi
  fi
elif [[ -z "$AZ_OK" ]] && command -v az >/dev/null; then :  # tenant skip already reported
else
  skip "az not available: identifier URI not checked"
fi

echo "Bot"
BOT_APP_ID="$(envval BOT_APP_ID)"
if [[ -n "$AZ_OK" && -n "$BOT_APP_ID" ]]; then
  BOT_ROWS="$(az resource list --resource-type Microsoft.BotService/botServices --query "[].[resourceGroup,name]" -o tsv 2>/dev/null || true)"
  BOT_FOUND=""
  while IFS=$'\t' read -r b_rg b_name; do
    [[ -n "$b_name" ]] || continue
    b_info="$(az bot show -g "$b_rg" -n "$b_name" --query "[properties.msaAppId,properties.endpoint]" -o tsv 2>/dev/null || true)"
    if [[ "$(head -1 <<<"$b_info" | tr 'A-Z' 'a-z')" == "$(tr 'A-Z' 'a-z' <<<"$BOT_APP_ID")" ]]; then
      BOT_FOUND="$b_name"; BOT_EP="$(sed -n 2p <<<"$b_info")"; break
    fi
  done <<<"$BOT_ROWS"
  if [[ -z "$BOT_ROWS" ]]; then skip "az not logged in or no bots visible: bot not checked"
  elif [[ -z "$BOT_FOUND" ]]; then fail "no Azure Bot uses BOT_APP_ID (run apps/teams/scripts/create-bot.sh; without it adding the app to a channel fails with BulkMembershipRequest)"
  elif [[ "$BOT_EP" == "https://${HOST}/api/bot/messages" ]]; then ok "bot ${BOT_FOUND} endpoint matches the edge host"
  else fail "bot ${BOT_FOUND} endpoint is ${BOT_EP:-empty}, expected https://${HOST}/api/bot/messages (run set-bot-endpoint.sh)"; fi
elif [[ -z "$AZ_OK" ]] && command -v az >/dev/null; then :  # tenant skip already reported
else
  skip "az not available: bot not checked"
fi
code="$(status -X POST "https://${HOST}/api/bot/messages" -H 'Content-Type: application/json' -H 'Authorization: Bearer aaa.bbb.ccc' -d '{}')"
[[ "$code" == 401 ]] && ok "POST /api/bot/messages with a junk token -> 401 (route reachable)" || fail "POST /api/bot/messages expected 401, got ${code}"
skip "real Bot Connector JWT path is not testable here: @mention the app in a channel or group chat and expect a sign-in card (a Worker 401 in wrangler tail means verification is failing)"

echo "Manifest"
ZIP="${REPO_ROOT}/packages/teams-manifest/agents-teams-app.zip"
if [[ ! -f "$ZIP" ]]; then
  fail "no packages/teams-manifest/agents-teams-app.zip (run packages/teams-manifest/zip.sh)"
else
  M="$(unzip -p "$ZIP" manifest.json 2>/dev/null || true)"
  if grep -q "\"${HOST}\"\|api://${HOST}/" <<<"$M"; then ok "manifest references ${HOST}"
  else fail "manifest in ${ZIP#"$REPO_ROOT/"} does not reference ${HOST} (rebuild and bump the version)"; fi
  echo "  zip: ${ZIP#"$REPO_ROOT/"}"
fi

echo; (( FAILS == 0 )) && echo "Smoke test passed." || echo "${FAILS} check(s) failed."
exit $(( FAILS > 0 ))
