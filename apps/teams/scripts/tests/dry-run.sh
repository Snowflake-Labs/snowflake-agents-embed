#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Dry-run tests for the Teams scripts (create-bot, set-svc-network-policy, mint-svc-pat, teardown, e2e-stack,
# set-edge-secrets, deploy-tab KV selection, deploy-spcs --create, validate-env) using stub az, snow, curl, npx,
# npm and docker.
#   bash apps/teams/scripts/tests/dry-run.sh
# Runs against a temp copy of the scripts, so the real apps/teams/.env is never read or written.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/apps/teams" "$TMP/bin"
cp -R "$SRC" "$TMP/apps/teams/scripts"
mkdir -p "$TMP/scripts" "$TMP/packages/teams-edge" "$TMP/packages/tab" "$TMP/node_modules/.bin"
cp -R "$SRC/../../../scripts/lib" "$TMP/scripts/lib"
cp "$SRC/../../../packages/teams-edge/wrangler.jsonc" "$TMP/packages/teams-edge/wrangler.jsonc"
printf '#!/bin/sh\nexit 0\n' > "$TMP/node_modules/.bin/tsc"; chmod +x "$TMP/node_modules/.bin/tsc"
cat > "$TMP/apps/teams/.env" <<'ENV'
BOT_APP_ID=11111111-2222-3333-4444-555555555555
AZURE_TENANT_ID=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
TAB_BASE_HOST=edge.example.workers.dev
SNOWFLAKE_USER=AGENTS_TEAMS_SVC
SNOWFLAKE_ACCOUNT=ORG-TESTACCT
ENV

cat > "$TMP/bin/az" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  "account show --query tenantId"*) echo aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee ;;
  "account show --query id"*) echo 00000000-0000-0000-0000-000000000000 ;;
  "ad app list"*) echo AzureADMyOrg ;;
  "resource list"*) : ;;
  "group exists"*) echo false ;;
  *) echo "unexpected az call: $*" >&2; exit 1 ;;
esac
STUB
cat > "$TMP/bin/snow" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *CURRENT_ACCOUNT_NAME*) echo '[{"A":"TESTACCT"}]' ;;
  *"SHOW PARAMETERS"*) echo '[]' ;;
  *) echo "unexpected snow call (state change in dry run?): $*" >&2; exit 1 ;;
esac
STUB
cat > "$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '173.245.48.0/20\n103.21.244.0/22\n'
STUB
# npx: answers the wrangler calls the scripts make; logs every call; anything else (deployments list) fails,
# which the scripts read as "Worker missing". KV_JSON names a file with the namespace list.
cat > "$TMP/bin/npx" <<'STUB'
#!/usr/bin/env bash
echo "npx $*" >> "${TD_LOG:-/dev/null}"
case "$*" in
  "wrangler kv namespace list"*) [[ -n "${KV_JSON:-}" ]] || exit 1; cat "$KV_JSON" ;;
  "wrangler kv namespace create "*) echo 'id = "0123456789abcdef0123456789abcdef"' ;;
  "wrangler secret bulk"*) cat > /dev/null ;;
  "wrangler deployments"*) exit 1 ;;
  "wrangler deploy "*) : ;;
  *) exit 1 ;;
esac
STUB
cat > "$TMP/bin/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm $*" >> "${TD_LOG:-/dev/null}"
STUB
chmod +x "$TMP/bin/"*

FAILS=0
check() { # name, haystack, needle
  if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi
}
refute() { # name, haystack, needle
  if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi
}
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }
# leaks NAME FILE VALUE... — fail when any secret VALUE shows up in FILE.
leaks() {
  local name="$1" file="$2" v hit=0; shift 2
  for v in "$@"; do grep -qF -- "$v" "$file" && hit=1; done
  if (( hit )); then echo "FAIL $name: a secret value leaked"; FAILS=$((FAILS+1)); else echo "ok   $name"; fi
}
mode_of() { stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1"; }
run() { PATH="$TMP/bin:$PATH" bash "$TMP/apps/teams/scripts/$1" "${@:2}" 2>&1; }

out="$(run create-bot.sh)"
check "create-bot dry run header"   "$out" "Dry run. --apply would run:"
check "create-bot endpoint"         "$out" "--endpoint https://edge.example.workers.dev/api/bot/messages"
check "create-bot app type"         "$out" "--app-type SingleTenant"
check "create-bot default name"     "$out" "-n agents-teams-bot-11111111"
check "create-bot teams channel"    "$out" "az bot msteams create"

out="$(run set-svc-network-policy.sh)"
check "policy account shown"        "$out" "Snowflake account: TESTACCT"
check "policy dry run"              "$out" "Dry run. SQL that --apply would run:"
check "policy create"               "$out" "CREATE NETWORK POLICY IF NOT EXISTS AGENTS_TEAMS_INGRESS_POLICY"
check "policy cidr list"            "$out" "'173.245.48.0/20', '103.21.244.0/22'"
check "policy attach"               "$out" "ALTER USER AGENTS_TEAMS_SVC SET NETWORK_POLICY = AGENTS_TEAMS_INGRESS_POLICY"
out="$(run set-svc-network-policy.sh --nat-cidr 153.45.19.0/24)"
check "policy --nat-cidr is added"  "$out" "'103.21.244.0/22', '153.45.19.0/24'"
# The default user is the service user, never SNOWFLAKE_USER from .env.
cp "$TMP/apps/teams/.env" "$TMP/policy.env"; echo "SNOWFLAKE_USER=ALICE" >> "$TMP/policy.env"
out="$(ENV_FILE="$TMP/policy.env" run set-svc-network-policy.sh)"
check "policy ignores SNOWFLAKE_USER" "$out" "PAT user:          AGENTS_TEAMS_SVC"
rc=0; out="$(run set-svc-network-policy.sh --user ALICE)" || rc=$?
expect_rc "policy refuses a non-Teams user" 1 "$rc"
check "policy names the prefix"     "$out" "not a AGENTS_TEAMS_* user"
check "policy sources the shared lib" "$(cat "$SRC/set-svc-network-policy.sh")" 'scripts/lib/svc-policy.sh'

if out="$(run create-bot.sh --bogus)"; then echo "FAIL create-bot accepted --bogus"; FAILS=$((FAILS+1)); else check "create-bot rejects unknown flag" "$out" "unknown argument"; fi

# mint-svc-pat.sh: wrapper over scripts/lib/pat.sh; Teams keeps the token as SNOWFLAKE_PAT too.
pat_src="$(cat "$SRC/mint-svc-pat.sh")"
check "pat wrapper sources scripts/lib/pat.sh" "$pat_src" 'scripts/lib/pat.sh'
check "pat ROLE_RESTRICTION role"   "$pat_src" 'ROLE="AGENTS_TEAMS_USER"'
check "pat keeps the documented name" "$pat_src" 'PAT_NAME=AGENTS_TEAMS_INGRESS_PAT'
mkdir -p "$TMP/patstate"
cat > "$TMP/bin/snow" <<STUB
#!/usr/bin/env bash
st="$TMP/patstate"
STUB
cat >> "$TMP/bin/snow" <<'STUB'
echo "snow $*" >> "$st/calls"
case "$*" in
  *CURRENT_ACCOUNT_NAME*) echo '[{"A":"TESTACCT"}]' ;;
  *"SHOW USER PROGRAMMATIC ACCESS TOKENS"*) [[ -f "$st/pat" ]] && echo '[{"name":"AGENTS_TEAMS_INGRESS_PAT"}]' || echo '[]' ;;
  *"ADD PROGRAMMATIC ACCESS TOKEN"*) touch "$st/pat"; echo '[{"token_name":"AGENTS_TEAMS_INGRESS_PAT","token_secret":"tok-TEAMS-SECRET-1"}]' ;;
  *"REMOVE PROGRAMMATIC ACCESS TOKEN"*) rm -f "$st/pat" ;;
  *) echo "unexpected snow call: $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$TMP/bin/snow"
printf 'SNOWFLAKE_ACCOUNT=ORG-TESTACCT\nSNOWFLAKE_CONNECTION=teamsconn\n' > "$TMP/pat.env"
out="$(ENV_FILE="$TMP/pat.env" run mint-svc-pat.sh)"
check "pat plan shows the restriction" "$out" "ADD PROGRAMMATIC ACCESS TOKEN AGENTS_TEAMS_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_TEAMS_USER'"
[[ ! -s "$TMP/patstate/calls" ]] && echo "ok   pat plan calls no snow" || { echo "FAIL pat plan called snow"; FAILS=$((FAILS+1)); }
out="$(ENV_FILE="$TMP/pat.env" run mint-svc-pat.sh --apply)"
check "pat writes SPCS_PAT"         "$(cat "$TMP/pat.env")" "SPCS_PAT=tok-TEAMS-SECRET-1"
check "pat writes SNOWFLAKE_PAT"    "$(cat "$TMP/pat.env")" "SNOWFLAKE_PAT=tok-TEAMS-SECRET-1"
refute "pat never prints the token" "$out" "tok-TEAMS-SECRET-1"
expect_rc "pat .env mode 600" 600 "$(mode_of "$TMP/pat.env")"
check "pat uses SNOWFLAKE_CONNECTION" "$(cat "$TMP/patstate/calls")" "sql -c teamsconn"
printf 'SNOWFLAKE_ACCOUNT=ORG-TESTACCT\nSNOWFLAKE_PAT=old-manual-token\n' > "$TMP/pat2.env"
rc=0; out="$(ENV_FILE="$TMP/pat2.env" run mint-svc-pat.sh --apply)" || rc=$?
expect_rc "pat refuses an existing SNOWFLAKE_PAT" 1 "$rc"
check "pat explains --replace"      "$out" "SNOWFLAKE_PAT is already set"
check "pat left the old token"      "$(cat "$TMP/pat2.env")" "SNOWFLAKE_PAT=old-manual-token"
rc=0; out="$(ENV_FILE="$TMP/pat.env" run mint-svc-pat.sh --user ALICE --apply --replace)" || rc=$?
expect_rc "pat refuses a non-Teams user" 1 "$rc"

# teardown.sh: plan is read-only, guards refuse
cat > "$TMP/bin/snow" <<'STUB'
#!/usr/bin/env bash
echo "snow $*" >> "$TD_LOG"
case "$*" in
  *CURRENT_ACCOUNT_NAME*) echo "[{\"A\":\"${STUB_ACCOUNT:-TESTACCT}\"}]" ;;
  *SHOW*) echo '[]' ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$TMP/bin/snow"
export TD_LOG="$TMP/td.log"; : > "$TD_LOG"
td() { PATH="$TMP/bin:$PATH" bash "$TMP/apps/teams/scripts/teardown.sh" "$@" 2>&1; }

out="$(td t1 plan)"
check "teardown lists service"      "$out" "AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS_E2E_T1"
check "teardown lists schema"       "$out" "CONFIG_E2E_T1"
check "teardown lists bot"          "$out" "agents-teams-bot-e2e-t1"
check "teardown lists worker"       "$out" "agents-teams-e2e-t1"
check "teardown plan reports missing" "$out" "missing"
check "teardown plan detaches the run policy" "$out" "unset it from AGENTS_TEAMS_ TEAMS_E2E_* users that carry it"
if grep -qE "DROP|ALTER|REMOVE" "$TD_LOG"; then echo "FAIL teardown plan changed state"; FAILS=$((FAILS+1)); else echo "ok   teardown plan is read-only"; fi
if out="$(td t1 down)"; then echo "FAIL teardown down ran without --yes"; FAILS=$((FAILS+1)); else check "teardown down needs --yes" "$out" "--yes"; fi
if out="$(td Bad_ID plan)"; then echo "FAIL teardown accepted a bad run id"; FAILS=$((FAILS+1)); else check "teardown rejects a bad run id" "$out" "run id"; fi
if out="$(STUB_ACCOUNT=OTHER td t1 plan)"; then echo "FAIL teardown ignored an account mismatch"; FAILS=$((FAILS+1)); else check "teardown refuses an account mismatch" "$out" "refusing to change anything"; fi
out="$(td t1 plan --verify)" && echo "ok   teardown --verify passes when nothing is left" || { echo "FAIL teardown --verify: $out"; FAILS=$((FAILS+1)); }

# teardown.sh down: the run policy is unset from our user first; a foreign user is never touched.
mkdir -p "$TMP/tdstate"
cat > "$TMP/bin/snow" <<STUB
#!/usr/bin/env bash
st="$TMP/tdstate"
STUB
cat >> "$TMP/bin/snow" <<'STUB'
echo "snow $*" >> "$TD_LOG"
q=""; a=("$@"); for ((i=0; i<${#a[@]}; i++)); do [[ "${a[i]}" == -q ]] && q="${a[i+1]}"; done
case "$q" in
  *CURRENT_ACCOUNT_NAME*) echo '[{"A":"TESTACCT"}]' ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(cat "$st/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then printf '001492 (42601): Network policy %s cannot be dropped because it is attached to USER with name %s.\n' "${q##* }" "$u" >&2; exit 1; fi ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    [[ -s "$st/attached" ]] && echo '[{"level":"USER","value":"AGENTS_TEAMS_E2E_T1_INGRESS_POLICY"}]' || echo '[]' ;;
  "ALTER USER "*" UNSET NETWORK_POLICY") : > "$st/attached" ;;
  SHOW*) echo '[]' ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/snow"
: > "$TD_LOG"; echo AGENTS_TEAMS_SVC > "$TMP/tdstate/attached"
rc=0; out="$(td t1 down --yes --keep-worker)" || rc=$?
expect_rc "teardown down succeeds after the detach" 0 "$rc"
check "teardown unsets the run policy from the svc user" "$(cat "$TD_LOG")" "ALTER USER AGENTS_TEAMS_SVC UNSET NETWORK_POLICY"
check "teardown drops the run policy" "$(cat "$TD_LOG")" "DROP NETWORK POLICY IF EXISTS AGENTS_TEAMS_E2E_T1_INGRESS_POLICY"
: > "$TD_LOG"; echo ALICE > "$TMP/tdstate/attached"
rc=0; out="$(td t1 down --yes --keep-worker)" || rc=$?
expect_rc "teardown fails when someone else carries the policy" 1 "$rc"
check "teardown names the foreign user" "$out" "attached to user ALICE, which is not one of ours"
refute "teardown never unsets a foreign user" "$(cat "$TD_LOG")" "ALTER USER ALICE"

# e2e-stack.sh: plan is read-only, up and down refuse without --yes or a bad run id
es() { PATH="$TMP/bin:$PATH" bash "$TMP/apps/teams/scripts/e2e-stack.sh" "$@" 2>&1; }
: > "$TD_LOG"
out="$(es t1 plan)"
check "e2e-stack plan service"      "$out" "AGENTS_TEAMS_E2E_T1"
check "e2e-stack plan host"         "$out" "agents-teams-e2e-t1.example.workers.dev"
check "e2e-stack plan bot"          "$out" "agents-teams-bot-e2e-t1"
if [[ -s "$TD_LOG" ]]; then echo "FAIL e2e-stack plan called snow"; FAILS=$((FAILS+1)); else echo "ok   e2e-stack plan is read-only"; fi
if out="$(es t1 up)"; then echo "FAIL e2e-stack up ran without --yes"; FAILS=$((FAILS+1)); else check "e2e-stack up needs --yes" "$out" "--yes"; fi
if out="$(es t1 down)"; then echo "FAIL e2e-stack down ran without --yes"; FAILS=$((FAILS+1)); else check "e2e-stack down needs --yes" "$out" "--yes"; fi
if out="$(es Bad_ID plan)"; then echo "FAIL e2e-stack accepted a bad run id"; FAILS=$((FAILS+1)); else check "e2e-stack rejects a bad run id" "$out" "run id"; fi
if out="$(es t1 up --yes)"; then echo "FAIL e2e-stack up ran without an e2e Entra app"; FAILS=$((FAILS+1)); else check "e2e-stack up needs the e2e Entra app" "$out" "E2E_ENTRA_APP_ID"; fi

# A full Path A .env for the edge and deploy tests (fake ids; the secret values are checked for leaks).
FULL="$TMP/full.env"
cat > "$FULL" <<'ENV'
SNOWFLAKE_ACCOUNT=ORG-TESTACCT
SNOWFLAKE_CONNECTION=teamsconn
SNOWFLAKE_USER=AGENTS_TEAMS_SVC
SNOWFLAKE_PAT=pat-SECRET-VALUE-0001
AZURE_TENANT_ID=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
BOT_APP_ID=11111111-2222-3333-4444-555555555555
BOT_APP_SECRET=bot-SECRET-VALUE-0002
OBO_CLIENT_ID=22222222-3333-4444-5555-666666666666
OBO_CLIENT_SECRET=obo-SECRET-VALUE-0003
SNOWFLAKE_ENTRA_APP_ID=33333333-4444-5555-6666-777777777777
DEFAULT_AGENT_FQN=SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT
APPS_API_HOST=apps-api.c1.eu-west-2.aws.app.snowflake.com
TEAMS_APP_ID=44444444-5555-6666-7777-888888888888
TAB_BASE_HOST=edge.example.workers.dev
TAB_BASE_URL=https://edge.example.workers.dev
SPCS_INGRESS_HOST=<instance>-<org>-<account>.snowflakecomputing.app
ENV
chmod 600 "$FULL"

# set-edge-secrets.sh: generated secrets go through env_set (one line each, mode 600, kept on re-run).
cp "$FULL" "$TMP/edge.env"; echo "SPCS_BASE=https://ingress.example.snowflakecomputing.app" >> "$TMP/edge.env"; chmod 644 "$TMP/edge.env"
: > "$TD_LOG"
rc=0; out="$(ENV_FILE="$TMP/edge.env" run set-edge-secrets.sh --create)" || rc=$?
expect_rc "set-edge-secrets runs with stubs" 0 "$rc"
expect_rc "one EDGE_SESSION_SECRET line" 1 "$(grep -c '^EDGE_SESSION_SECRET=' "$TMP/edge.env")"
expect_rc "one BOT_LINK_SECRET line" 1 "$(grep -c '^BOT_LINK_SECRET=' "$TMP/edge.env")"
expect_rc "set-edge-secrets leaves .env mode 600" 600 "$(mode_of "$TMP/edge.env")"
es1="$(grep '^EDGE_SESSION_SECRET=' "$TMP/edge.env")"
ENV_FILE="$TMP/edge.env" run set-edge-secrets.sh --create >/dev/null
check "a re-run keeps EDGE_SESSION_SECRET" "$(cat "$TMP/edge.env")" "$es1"
check "secrets go to the Worker in bulk" "$(cat "$TD_LOG")" "npx wrangler secret bulk --name edge"
printf '%s' "$out" > "$TMP/out.txt"
leaks "set-edge-secrets prints no secret" "$TMP/out.txt" pat-SECRET-VALUE-0001 obo-SECRET-VALUE-0003 "${es1#*=}"
refute "set-edge-secrets has no >> append" "$(cat "$SRC/set-edge-secrets.sh")" '>> "$ENV_FILE"'

# deploy-tab.sh --create: only a Teams-owned KV title is reused; the id goes through env_set.
kv() { printf '%s' "$1" > "$TMP/kv.json"; }
cp "$FULL" "$TMP/tab.env"
kv '[{"id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "title": "BOT_LINKS"}, {"id": "cccccccccccccccccccccccccccccccc", "title": "SLACK_BOT_LINKS"}]'
: > "$TD_LOG"
rc=0; out="$(KV_JSON="$TMP/kv.json" ENV_FILE="$TMP/tab.env" run deploy-tab.sh --create)" || rc=$?
expect_rc "deploy-tab --create runs with stubs" 0 "$rc"
check "a bare BOT_LINKS is not reused" "$out" "a KV namespace titled BOT_LINKS exists but is not reused"
check "creates TEAMS_BOT_LINKS"     "$(cat "$TD_LOG")" "npx wrangler kv namespace create TEAMS_BOT_LINKS"
check "records the new KV id"       "$(cat "$TMP/tab.env")" "BOT_LINKS_KV_ID=0123456789abcdef0123456789abcdef"
refute "never picks Slack's namespace" "$(cat "$TMP/tab.env")" "cccccccccccccccccccccccccccccccc"
expect_rc "deploy-tab leaves .env mode 600" 600 "$(mode_of "$TMP/tab.env")"
cp "$FULL" "$TMP/tab.env"
kv '[{"id": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "title": "edge-BOT_LINKS"}, {"id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "title": "BOT_LINKS"}]'
: > "$TD_LOG"
out="$(KV_JSON="$TMP/kv.json" ENV_FILE="$TMP/tab.env" run deploy-tab.sh --create)"
check "reuses <worker>-BOT_LINKS"    "$(cat "$TMP/tab.env")" "BOT_LINKS_KV_ID=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
refute "no namespace created when one is reused" "$(cat "$TD_LOG")" "kv namespace create"
expect_rc "one BOT_LINKS_KV_ID line" 1 "$(grep -c '^BOT_LINKS_KV_ID=' "$TMP/tab.env")"
refute "deploy-tab has no perl -pi or >> writer" "$(cat "$SRC/deploy-tab.sh")" 'perl -pi'

# deploy-spcs.sh: --create renders create-dev-service.sql, writes the ingress, skips the smoke test until
# the Worker exists; a plain run refuses a missing service. Stateful snow stub; docker only tags and pushes.
mkdir -p "$TMP/spcs"
cat > "$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "${TD_LOG:-/dev/null}"
[[ "$1" == push ]] && echo "latest: digest: sha256:1111111111111111111111111111111111111111111111111111111111111111 size: 1234"
exit 0
STUB
cat > "$TMP/bin/snow" <<STUB
#!/usr/bin/env bash
st="$TMP/spcs"
STUB
cat >> "$TMP/bin/snow" <<'STUB'
echo "snow $*" >> "$st/calls"
q=""; f=""; a=("$@")
for ((i=0; i<${#a[@]}; i++)); do [[ "${a[i]}" == -q ]] && q="${a[i+1]}"; [[ "${a[i]}" == -f ]] && f="${a[i+1]}"; done
if [[ -n "$f" ]]; then
  cat "$f" >> "$st/applied.sql"
  grep -q '^CREATE SERVICE' "$f" && touch "$st/exists"
  exit 0
fi
case "$q" in
  *CURRENT_ACCOUNT_NAME*) echo '[{"A":"TESTACCT"}]' ;;
  "SHOW SERVICES LIKE "*) [[ -f "$st/exists" ]] && echo '[{"name":"AGENTS_TEAMS"}]' || echo '[]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW ENDPOINTS IN SERVICE "*) echo '[{"name":"https","ingress_url":"abc123-org-testacct.snowflakecomputing.app"}]' ;;
  "DESCRIBE SERVICE "*) python3 -c 'import json,sys; print(json.dumps([{"spec": open(sys.argv[1]).read()}]))' "$st/spec.yml" ;;
  SHOW*) echo '[]' ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/snow" "$TMP/bin/docker"
cp "$FULL" "$TMP/spcs.env"
: > "$TD_LOG"
rc=0; out="$(ENV_FILE="$TMP/spcs.env" READY_TIMEOUT_SECS=5 run deploy-spcs.sh --no-build --skip-validate)" || rc=$?
expect_rc "a plain roll refuses a missing service" 1 "$rc"
check "the refusal points at --create" "$out" "First install: deploy-spcs.sh --create"
refute "nothing pushed before the refusal" "$(cat "$TD_LOG")" "docker push"
rc=0; out="$(ENV_FILE="$TMP/spcs.env" READY_TIMEOUT_SECS=5 run deploy-spcs.sh --create --no-build)" || rc=$?
expect_rc "deploy-spcs --create succeeds" 0 "$rc"
check "--create validates in spcs-create mode" "$out" "deploy-spcs.sh --create writes it once the service is up"
check "--create renders the CORS origin" "$(cat "$TMP/spcs/applied.sql")" 'Access-Control-Allow-Origin: ["https://edge.example.workers.dev"]'
refute "--create leaves no placeholder" "$(cat "$TMP/spcs/applied.sql")" "REPLACE_WITH_TAB_BASE_HOST"
check "--create runs as SYSADMIN"   "$(cat "$TMP/spcs/applied.sql")" "USE ROLE SYSADMIN;"
check "--create grants the endpoint role" "$(cat "$TMP/spcs/applied.sql")" "TO ROLE AGENTS_TEAMS_USER"
check "--create writes SPCS_INGRESS_HOST" "$(cat "$TMP/spcs.env")" "SPCS_INGRESS_HOST=abc123-org-testacct.snowflakecomputing.app"
check "--create writes SPCS_BASE"   "$(cat "$TMP/spcs.env")" "SPCS_BASE=https://abc123-org-testacct.snowflakecomputing.app"
check "--create skips the smoke test without a Worker" "$out" "skipped: the edge Worker edge does not exist yet"
check "snow uses SNOWFLAKE_CONNECTION" "$(cat "$TMP/spcs/calls")" "sql -c teamsconn"
check "registry login uses SNOWFLAKE_CONNECTION" "$(cat "$TMP/spcs/calls")" "spcs image-registry login -c teamsconn"
printf '%s' "$out" > "$TMP/out.txt"
leaks "deploy-spcs prints no secret" "$TMP/out.txt" pat-SECRET-VALUE-0001 bot-SECRET-VALUE-0002 obo-SECRET-VALUE-0003
rc=0; out="$(ENV_FILE="$TMP/spcs.env" READY_TIMEOUT_SECS=5 run deploy-spcs.sh --create --no-build)" || rc=$?
expect_rc "--create refuses an existing service" 1 "$rc"
check "the refusal says to drop --create" "$out" "Drop --create to roll it"
# --create makes a new service, so a different SPCS_BASE in .env is stale and replaced.
rm -f "$TMP/spcs/exists"; cp "$FULL" "$TMP/spcs.env"; echo "SPCS_BASE=https://old.example.snowflakecomputing.app" >> "$TMP/spcs.env"
rc=0; out="$(ENV_FILE="$TMP/spcs.env" READY_TIMEOUT_SECS=5 run deploy-spcs.sh --create --no-build)" || rc=$?
expect_rc "--create replaces a stale SPCS_BASE (exit 0)" 0 "$rc"
refute "the stale SPCS_BASE is replaced" "$(cat "$TMP/spcs.env")" "SPCS_BASE=https://old.example.snowflakecomputing.app"
# A roll of the existing service re-pins the digest; --update-env then rewrites SPCS_BASE.
# The stub's DESCRIBE already carries the pushed digest, so the read-back after the ALTER passes.
printf 'spec:\n  containers:\n    - name: agents-teams-app\n      image: "/agents_teams_app_db/public/image_repo/agents-teams-app:latest"\n      sha256: "@sha256:1111111111111111111111111111111111111111111111111111111111111111"\n      env:\n        SNOWFLAKE_HOST_MODE: account\n  endpoints:\n    - name: https\n      corsSettings:\n        Access-Control-Allow-Origin: ["https://old.example.workers.dev"]\n' > "$TMP/spcs/spec.yml"
: > "$TMP/spcs/applied.sql"
rc=0; out="$(ENV_FILE="$TMP/spcs.env" READY_TIMEOUT_SECS=5 run deploy-spcs.sh --no-build --update-env)" || rc=$?
expect_rc "a roll with --update-env succeeds" 0 "$rc"
check "the roll ALTERs the service" "$(cat "$TMP/spcs/applied.sql")" "ALTER SERVICE AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS FROM SPECIFICATION"
check "the roll syncs the CORS origin" "$(cat "$TMP/spcs/applied.sql")" 'Access-Control-Allow-Origin: ["https://edge.example.workers.dev"]'
check "--update-env rewrites SPCS_BASE" "$(cat "$TMP/spcs.env")" "SPCS_BASE=https://abc123-org-testacct.snowflakecomputing.app"
check "a roll runs the smoke test"  "$out" "Host under test: edge.example.workers.dev"

# validate-env.sh: VALIDATE_FOR=spcs-create downgrades a missing upstream; --live runs the shared checks.
cp "$FULL" "$TMP/val.env"
rc=0; out="$(ENV_FILE="$TMP/val.env" run validate-env.sh)" || rc=$?
expect_rc "validate fails on the .env.example ingress placeholder" 1 "$rc"
check "validate asks for the upstream" "$out" "set SPCS_INGRESS_HOST or SPCS_BASE"
rc=0; out="$(VALIDATE_FOR=spcs-create ENV_FILE="$TMP/val.env" run validate-env.sh)" || rc=$?
expect_rc "validate passes in spcs-create mode" 0 "$rc"
cat > "$TMP/bin/snow" <<'STUB'
#!/usr/bin/env bash
q=""; a=("$@"); for ((i=0; i<${#a[@]}; i++)); do [[ "${a[i]}" == -q ]] && q="${a[i+1]}"; done
case "$q" in
  *CURRENT_ACCOUNT_NAME*) echo '[{"A":"TESTACCT"}]' ;;
  "SHOW ENDPOINTS IN SERVICE "*) echo '[{"ingress_url":"abc123-org-testacct.snowflakecomputing.app"}]' ;;
  "SHOW GRANTS TO ROLE AGENTS_TEAMS_USER") echo '[{"privilege":"USAGE","granted_on":"AGENT","name":"SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT"},{"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS.ALL_ENDPOINTS_USAGE"},{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_TEAMS_APP_DB.CONFIG.BOT_APP_SECRET"}]' ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER AGENTS_TEAMS_SVC") echo '[{"level":"USER","value":"AGENTS_TEAMS_INGRESS_POLICY"}]' ;;
  "DESCRIBE NETWORK POLICY "*) echo '[{"name":"ALLOWED_IP_LIST","value":"173.245.48.0/20,153.45.19.0/24"}]' ;;
  *) echo '[]' ;;
esac
STUB
chmod +x "$TMP/bin/snow"
sed -i.bak 's/^SPCS_INGRESS_HOST=.*/SPCS_INGRESS_HOST=abc123-org-testacct.snowflakecomputing.app/' "$TMP/val.env"
rc=0; out="$(ENV_FILE="$TMP/val.env" run validate-env.sh --live)" || rc=$?
check "--live checks the ingress"   "$out" "SPCS_INGRESS_HOST matches the live endpoint"
check "--live checks the agent grant" "$out" "AGENTS_TEAMS_USER has USAGE on agent SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT"
check "--live checks the endpoint role" "$out" "AGENTS_TEAMS_USER holds a service role on AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS"
check "--live checks the svc policy" "$out" "AGENTS_TEAMS_SVC uses network policy AGENTS_TEAMS_INGRESS_POLICY"
check "--live flags READ on a secret" "$out" "holds grants on secret(s)"
expect_rc "--live fails on a secret grant" 1 "$rc"

# No raw snow calls or SNOWFLAKE_DEFAULT_CONNECTION_NAME left: every script goes through scripts/lib/snow.sh.
for s in deploy-spcs fill-dev-secrets push-dev-image smoke-test validate-env; do
  body="$(grep -vE '^[[:space:]]*(#|--|echo )' "$SRC/$s.sh")"
  if grep -qE '(^|[^_[:alnum:]])snow (sql|spcs)|SNOWFLAKE_DEFAULT_CONNECTION_NAME|SNOW\[@\]' <<<"$body"; then
    echo "FAIL $s.sh still calls snow directly"; FAILS=$((FAILS+1))
  else echo "ok   $s.sh uses snow_sql"; fi
done

# --- fill-dev-secrets.sh: the integration gets an allowed or a blocked roles list, never two non-empty ones (003521) ---
cp "$FULL" "$TMP/fds.env"
source "$SRC/../../../scripts/lib/env-write.sh"
for pin in "" AGENTS_TEAMS_USER; do
  ENV_SET_VAL="$pin" ENV_SET_ALLOW_EMPTY=1 env_set "$TMP/fds.env" SNOWFLAKE_OAUTH_ROLE
  rc=0; out="$(ENV_FILE="$TMP/fds.env" run fill-dev-secrets.sh -o "$TMP/fds.sql")" || rc=$?
  expect_rc "fill-dev-secrets -o (role '${pin:-any}')" 0 "$rc"
  sql="$(cat "$TMP/fds.sql" 2>/dev/null)"
  set_block="$(awk '/CORTEX_TEAMS_OAUTH SET/,/;/' <<<"$sql")"
  if grep -q 'ALLOWED_ROLES_LIST = ([^)]' <<<"$set_block" && grep -q 'BLOCKED_ROLES_LIST = ([^)]' <<<"$set_block"; then
    echo "FAIL fill-dev-secrets sets two non-empty roles lists (role '${pin:-any}')"; FAILS=$((FAILS+1))
  else echo "ok   fill-dev-secrets sets one roles list (role '${pin:-any}')"; fi
  if [[ -n "$pin" ]]; then
    check "pinned: empties the blocked list" "$set_block" "EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ()"
    check "pinned: allows only the role" "$set_block" "EXTERNAL_OAUTH_ALLOWED_ROLES_LIST = ('AGENTS_TEAMS_USER')"
    check "pinned: any-role off" "$set_block" "EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE'"
  else
    check "role-any: empties the allowed list" "$set_block" "EXTERNAL_OAUTH_ALLOWED_ROLES_LIST = ()"
    check "role-any: blocks the admin roles" "$set_block" "EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN'"
  fi
done

# --- check-role-pin.sh: read-only role pin check (stubbed snow and az) ---
RP="$TMP/rp"; mkdir -p "$RP/bin"
cat > "$RP/bin/snow" <<STUB
#!/usr/bin/env bash
RP="$RP"
STUB
cat >> "$RP/bin/snow" <<'STUB'
q=""; while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; *) shift ;; esac; done
case "$q" in
  "SHOW USERS") echo "[{\"name\":\"TEAMS_E2E\",\"login_name\":\"E2E@EXAMPLE.ONMICROSOFT.COM\",\"default_role\":\"$(cat "$RP/default_role" 2>/dev/null || echo AGENTS_TEAMS_USER)\"}]" ;;
  *INFORMATION_SCHEMA.QUERY_HISTORY\(*) cat "$RP/roles.json" ;;
esac
STUB
cat > "$RP/bin/az" <<STUB
#!/usr/bin/env bash
RP="$RP"
STUB
cat >> "$RP/bin/az" <<'STUB'
[[ " $* " == *" --query api "* ]] && { cat "$RP/api.json"; exit 0; }
printf 'session:role-any\nsession:role:AGENTS_TEAMS_USER\n'
STUB
chmod +x "$RP/bin/snow" "$RP/bin/az"
printf 'SNOWFLAKE_ACCOUNT=org-acct\nSNOWFLAKE_ENTRA_APP_ID=00000000-0000-0000-0000-000000000001\nOBO_CLIENT_ID=00000000-0000-0000-0000-0000000000b0\nSNOWFLAKE_OAUTH_ROLE=AGENTS_TEAMS_USER\nSNOWFLAKE_SCOPE=api://00000000-0000-0000-0000-000000000001/session:role:AGENTS_TEAMS_USER\n' > "$RP/.env"
api_json() { # pre-authorized scope values for the OBO app
  python3 -c 'import json,sys; ids={"session:role-any":"1","session:role:AGENTS_TEAMS_USER":"2","session:role:COWORK_TEAMS_USER":"3"}; print(json.dumps({"oauth2PermissionScopes":[{"id":i,"value":v} for v,i in ids.items()],"preAuthorizedApplications":[{"appId":"00000000-0000-0000-0000-0000000000b0","delegatedPermissionIds":[ids[v] for v in sys.argv[1:]]}]}))' "$@" > "$RP/api.json"
}
api_json session:role-any session:role:AGENTS_TEAMS_USER
printf 'TEAMS_USERNAME=e2e@example.onmicrosoft.com\n' > "$RP/.env.test"
echo '[{"R":"AGENTS_TEAMS_USER"}]' > "$RP/roles.json"
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env" TEST_ENV="$RP/.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin passes when every query ran as the pinned role" 0 "$rc"
check "role pin: Entra exposes the scope" "$out" "exposes session:role:AGENTS_TEAMS_USER"
check "role pin: queries ran only as the role" "$out" "ran only as AGENTS_TEAMS_USER"
echo '[{"R":"AGENTS_TEAMS_USER"},{"R":"ACCOUNTADMIN"}]' > "$RP/roles.json"
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env" TEST_ENV="$RP/.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin fails when a query ran as another role" 1 "$rc"
check "role pin names the stray role" "$out" "ACCOUNTADMIN"
cat > "$RP/bin/az" <<'STUB'
#!/usr/bin/env bash
printf 'session:role-any\nsession:role:agents_teams_user\n'
STUB
echo '[{"R":"AGENTS_TEAMS_USER"}]' > "$RP/roles.json"
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env" TEST_ENV="$RP/.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin fails when Entra exposes the scope in another case (Entra is case-sensitive)" 1 "$rc"
cat > "$RP/bin/az" <<STUB
#!/usr/bin/env bash
RP="$RP"
STUB
cat >> "$RP/bin/az" <<'STUB'
[[ " $* " == *" --query api "* ]] && { cat "$RP/api.json"; exit 0; }
printf 'session:role-any\nsession:role:AGENTS_TEAMS_USER\n'
STUB
cp "$RP/.env" "$RP/.env.with-user"; printf 'TEAMS_USERNAME=e2e@example.onmicrosoft.com\n' >> "$RP/.env.with-user"
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env.with-user" TEST_ENV="$RP/missing.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin reads TEAMS_USERNAME from .env when there is no .env.test" 0 "$rc"
check "role pin: .env user's queries checked" "$out" "ran only as AGENTS_TEAMS_USER"
check "role pin: OBO pre-authorized for one role" "$out" "pre-authorized for no other session:role scope"
api_json session:role-any session:role:AGENTS_TEAMS_USER session:role:COWORK_TEAMS_USER
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env.with-user" TEST_ENV="$RP/missing.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin only warns when the OBO app is pre-authorized for a second role" 0 "$rc"
check "role pin warns about the second role" "$out" "WARN"
check "role pin names the second role" "$out" "also pre-authorized for session:role:COWORK_TEAMS_USER"
api_json session:role-any session:role:AGENTS_TEAMS_USER
check "role pin: default role matches" "$out" "DEFAULT_ROLE is AGENTS_TEAMS_USER"
echo COWORK_TEAMS_USER > "$RP/default_role"
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env.with-user" TEST_ENV="$RP/missing.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin fails when the user's DEFAULT_ROLE is another role (390317)" 1 "$rc"
check "role pin prints the DEFAULT_ROLE fix" "$out" 'SET DEFAULT_ROLE = AGENTS_TEAMS_USER'
rm -f "$RP/default_role"
grep -q "AGENTS_TEAMS_APP_DB.INFORMATION_SCHEMA.QUERY_HISTORY(" "$SRC/check-role-pin.sh" && echo "ok   role pin qualifies QUERY_HISTORY with a database" || { echo "FAIL role pin query has no database"; FAILS=$((FAILS+1)); }
printf 'SNOWFLAKE_ACCOUNT=org-acct\nSNOWFLAKE_ENTRA_APP_ID=00000000-0000-0000-0000-000000000001\n' > "$RP/.env"
rc=0; out="$(PATH="$RP/bin:$PATH" ENV_FILE="$RP/.env" TEST_ENV="$RP/.env.test" bash "$SRC/check-role-pin.sh" 2>&1)" || rc=$?
expect_rc "role pin fails without SNOWFLAKE_OAUTH_ROLE (role-any)" 1 "$rc"
check "role pin explains role-any" "$out" "session:role-any"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
