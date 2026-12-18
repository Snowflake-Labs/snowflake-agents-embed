#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Dry-run tests for create-bot.sh, set-svc-network-policy.sh and teardown.sh using stub az, snow, curl and npx.
#   bash apps/teams/scripts/tests/dry-run.sh
# Runs against a temp copy of the scripts, so the real apps/teams/.env is never read or written.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/apps/teams" "$TMP/bin"
cp -R "$SRC" "$TMP/apps/teams/scripts"
mkdir -p "$TMP/scripts" "$TMP/packages/teams-edge"
cp -R "$SRC/../../../scripts/lib" "$TMP/scripts/lib"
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
cat > "$TMP/bin/npx" <<'STUB'
#!/usr/bin/env bash
echo "npx $*" >> "$TD_LOG"; exit 1
STUB
chmod +x "$TMP/bin/"*

FAILS=0
check() { # name, haystack, needle
  if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi
}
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

if out="$(run create-bot.sh --bogus)"; then echo "FAIL create-bot accepted --bogus"; FAILS=$((FAILS+1)); else check "create-bot rejects unknown flag" "$out" "unknown argument"; fi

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
if grep -qE "DROP|ALTER|REMOVE" "$TD_LOG"; then echo "FAIL teardown plan changed state"; FAILS=$((FAILS+1)); else echo "ok   teardown plan is read-only"; fi
if out="$(td t1 down)"; then echo "FAIL teardown down ran without --yes"; FAILS=$((FAILS+1)); else check "teardown down needs --yes" "$out" "--yes"; fi
if out="$(td Bad_ID plan)"; then echo "FAIL teardown accepted a bad run id"; FAILS=$((FAILS+1)); else check "teardown rejects a bad run id" "$out" "run id"; fi
if out="$(STUB_ACCOUNT=OTHER td t1 plan)"; then echo "FAIL teardown ignored an account mismatch"; FAILS=$((FAILS+1)); else check "teardown refuses an account mismatch" "$out" "refusing to change anything"; fi
out="$(td t1 plan --verify)" && echo "ok   teardown --verify passes when nothing is left" || { echo "FAIL teardown --verify: $out"; FAILS=$((FAILS+1)); }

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

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
