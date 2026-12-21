#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# check-role-pin.sh — read-only live check that Teams users reach Snowflake only as SNOWFLAKE_OAUTH_ROLE.
#
#   bash apps/teams/scripts/check-role-pin.sh [--hours N] [-c <snow connection>]
#
# 1. .env pins a role: SNOWFLAKE_OAUTH_ROLE is set and SNOWFLAKE_SCOPE (if set) is .../session:role:<SNOWFLAKE_OAUTH_ROLE>, the
#    value set-edge-secrets.sh requests (Entra matches scope values case-sensitively).
# 2. The Snowflake Entra app exposes that scope (az ad app show; needs `az login --tenant <AZURE_TENANT_ID>`).
# 3. The e2e user's queries in the last N hours (default 2) ran only as that role. Chat once in Teams as
#    TEAMS_USERNAME (apps/teams/.env.test, else apps/teams/.env) first. Needs a role that can read the user's query history.
# Anything that cannot be checked is SKIP, never ok. Exits 1 on FAIL.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$REPO_ROOT/scripts/lib/log.sh"
source "$REPO_ROOT/scripts/lib/env.sh"
source "$REPO_ROOT/scripts/lib/snow.sh"
FAILS=0
ok()   { echo -e "  ${GREEN}ok${NC}    $*"; }
skip() { echo -e "  ${YELLOW}SKIP${NC}  $*"; }
fail() { echo -e "  ${RED}FAIL${NC}  $*"; FAILS=$((FAILS+1)); }
warn() { echo -e "  ${YELLOW}WARN${NC}  $*"; }

ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/teams/.env}"
TEST_ENV="${TEST_ENV:-$REPO_ROOT/apps/teams/.env.test}"
HOURS=2; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --hours) HOURS="${2:?--hours needs a number}"; shift 2 ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '4,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no apps/teams/.env"
[[ "$HOURS" =~ ^[0-9]+$ ]] && (( HOURS >= 1 && HOURS <= 168 )) || die "--hours must be 1-168"

echo "1. .env"
ROLE_RAW="$(envval SNOWFLAKE_OAUTH_ROLE)"
ROLE="$(printf '%s' "$ROLE_RAW" | tr '[:lower:]' '[:upper:]')"
SCOPE="$(envval SNOWFLAKE_SCOPE)"
APP_ID="$(envval SNOWFLAKE_ENTRA_APP_ID)"
WANT=""
if [[ -z "$ROLE" ]]; then
  fail "SNOWFLAKE_OAUTH_ROLE is not set: users get session:role-any (any role the user holds). Set it to AGENTS_TEAMS_USER"
elif [[ ! "$ROLE" =~ ^[A-Z_][A-Z0-9_$]*$ ]]; then
  fail "SNOWFLAKE_OAUTH_ROLE is not a plain role name"; ROLE=""
else
  WANT="session:role:${ROLE_RAW}"
  ok "SNOWFLAKE_OAUTH_ROLE=${ROLE}"
  if [[ -z "$SCOPE" ]]; then skip "SNOWFLAKE_SCOPE not in .env (set-edge-secrets.sh derives it)"
  elif [[ "$SCOPE" == "api://${APP_ID}/${WANT}" ]]; then ok "SNOWFLAKE_SCOPE asks for ${WANT}"
  else fail "SNOWFLAKE_SCOPE is ${SCOPE##*/}, want ${WANT} (re-run set-edge-secrets.sh and fill-dev-secrets.sh)"; fi
fi

echo "2. Entra"
if [[ -z "$WANT" || -z "$APP_ID" ]]; then skip "no pinned scope or SNOWFLAKE_ENTRA_APP_ID"
elif ! command -v az >/dev/null; then skip "az CLI not installed"
else
  scopes="$(az ad app show --id "$APP_ID" --query "api.oauth2PermissionScopes[].value" -o tsv 2>/dev/null)"
  if [[ -z "$scopes" ]]; then skip "could not read the Snowflake Entra app (az login --tenant \$AZURE_TENANT_ID; a Graph token revoked by CAE (TokenIssuedBeforeRevocationTimestamp) needs az login --tenant <AZURE_TENANT_ID> --scope https://graph.microsoft.com//.default)"
  elif grep -qx "$WANT" <<<"$scopes"; then ok "the Snowflake Entra app exposes ${WANT}"
  else fail "the Snowflake Entra app does not expose ${WANT} (Expose an API, add the scope; then grant the OBO app consent)"; fi
  # Entra puts every scope the OBO app is pre-authorized for into the token. A second session:role:<X> is refused by the
  # allowed roles list, but it is one integration change away from working, so it is reported.
  OBO_ID="$(envval OBO_CLIENT_ID)"
  if [[ -n "$scopes" && -n "$OBO_ID" ]]; then
    others="$(az ad app show --id "$APP_ID" --query api -o json 2>/dev/null | python3 -c '
import json, sys
api = json.load(sys.stdin); obo, want = sys.argv[1], sys.argv[2]
names = {s["id"]: s["value"] for s in api.get("oauth2PermissionScopes") or []}
for p in api.get("preAuthorizedApplications") or []:
    if p.get("appId") == obo:
        print(",".join(v for v in map(names.get, p.get("delegatedPermissionIds") or []) if v and v.startswith("session:role:") and v != want))
' "$OBO_ID" "$WANT" 2>/dev/null || true)"
    if [[ -z "$others" ]]; then ok "the OBO app is pre-authorized for no other session:role scope"
    else warn "the OBO app is also pre-authorized for ${others}, so the token lists it (refused by the allowed roles list; remove it from Expose an API > Authorized client applications)"; fi
  fi
fi

echo "3. Snowflake"
# The e2e suite reads TEAMS_USERNAME from apps/teams/.env (e2e/load-env.ts); .env.test wins when it sets it.
UPN=""; [[ -f "$TEST_ENV" ]] && UPN="$(ENV_FILE="$TEST_ENV" envval TEAMS_USERNAME)"
[[ -n "$UPN" ]] || UPN="$(envval TEAMS_USERNAME)"
if [[ -z "$ROLE" ]]; then skip "no pinned role"
elif [[ -z "$UPN" ]]; then skip "TEAMS_USERNAME not set in apps/teams/.env or .env.test"
elif ! command -v snow >/dev/null; then skip "snow CLI not installed"
else
  users="$(snow_sql --format json -q "SHOW USERS" 2>/dev/null || true)"
  row="$(UPN="$UPN" python3 -c '
import json, os, sys
try:
    rows = json.load(sys.stdin)
except Exception:
    sys.exit(0)
want = os.environ["UPN"].upper()
r = next((r for r in rows if str(r.get("login_name", "")).upper() == want), None)
print(r["name"] + "\t" + str(r.get("default_role") or "") if r else "")' <<<"$users")"
  name="${row%%$'\t'*}"; default_role="$(printf '%s' "${row#*$'\t'}" | tr '[:lower:]' '[:upper:]')"
  if [[ -z "$name" ]]; then skip "no Snowflake user with LOGIN_NAME ${UPN} visible to this connection"
  else
    # Cortex REST calls (threads, agent:run) take no role: Snowflake uses DEFAULT_ROLE and refuses it (390317) when the
    # token does not list it.
    if [[ "$default_role" == "$ROLE" ]]; then ok "${name}'s DEFAULT_ROLE is ${ROLE}"
    else fail "${name}'s DEFAULT_ROLE is ${default_role:-unset}, want ${ROLE}: Cortex REST calls use DEFAULT_ROLE, which the pinned token refuses (390317). ALTER USER \"${name}\" SET DEFAULT_ROLE = ${ROLE}"; fi
    # QUERY_HISTORY_BY_USER returns nothing for External OAuth sessions; QUERY_HISTORY filtered by user does.
    roles="$(snow_sql --format json -q "SELECT DISTINCT role_name AS R FROM TABLE(AGENTS_TEAMS_APP_DB.INFORMATION_SCHEMA.QUERY_HISTORY(END_TIME_RANGE_START => DATEADD('hour', -${HOURS}, CURRENT_TIMESTAMP()), RESULT_LIMIT => 10000)) WHERE user_name = '${name//\'/\'\'}'" 2>/dev/null \
      | python3 -c 'import json,sys; print(" ".join(sorted({str(r["R"]).upper() for r in json.load(sys.stdin) if r.get("R")})))' 2>/dev/null || true)"
    if [[ -z "$roles" ]]; then skip "no queries by ${name} in the last ${HOURS}h (chat once in Teams, or this role cannot read them)"
    elif [[ "$roles" == "$ROLE" ]]; then ok "${name}'s queries in the last ${HOURS}h ran only as ${ROLE}"
    else fail "${name}'s queries in the last ${HOURS}h ran as: ${roles} (want only ${ROLE})"; fi
  fi
fi

echo
if (( FAILS )); then echo "${FAILS} check(s) failed"; exit 1; fi
echo "role pin checks passed (SKIPs are not passes)"
