#!/usr/bin/env bash
# Offline checks for the shared script libraries (scripts/lib): env_set, svc-policy, pat, policy-detach, role-grants,
# live-checks and the snow connection default. Every snow and curl call goes to a stub; files live in a temp dir.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
L="$ROOT/scripts/lib"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }

for f in "$L"/*.sh "$ROOT/scripts/role-grants.sh"; do
  if bash -n "$f"; then echo "ok   syntax ${f#"$L"/}"; else echo "FAIL syntax ${f#"$L"/}"; FAILS=$((FAILS+1)); fi
done

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/state"
: > "$T/calls.log"; : > "$T/sql.log"

# snow stub: answers from $T/state; logs every connection and statement.
cat > "$T/bin/snow" <<STUB
#!/usr/bin/env bash
T="$T"
STUB
cat >> "$T/bin/snow" <<'STUB'
q=""; conn=""; all="$*"
while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; -c) conn="$2"; shift 2 ;; *) shift ;; esac; done
echo "conn=${conn:-<default>} $all" >> "$T/calls.log"
echo "$q" >> "$T/sql.log"
st="$T/state"
case "$q" in
  "SELECT CURRENT_ACCOUNT_NAME()"*) echo '[{"A":"MYACCT"}]' ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(head -1 "$st/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then
      printf '╭─ Error ──────────────────╮\n│ 001492 (42601): Network policy %s cannot be │\n│ dropped because it is attached to USER with name │\n│ %s.  │\n╰──────────────────────────╯\n' "${q##* }" "$u" >&2
      exit 1
    fi ;;
  "ALTER USER "*" UNSET NETWORK_POLICY")
    u="${q#ALTER USER }"; u="${u%% *}"; grep -vx "$u" "$st/attached" > "$st/a.tmp" || true; mv "$st/a.tmp" "$st/attached" ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    u="${q##* }"
    if grep -qx "$u" "$st/attached" 2>/dev/null; then echo "[{\"level\":\"USER\",\"value\":\"$(cat "$st/attached_policy")\"}]"
    elif [[ -f "$st/user_policy_$u" ]]; then echo "[{\"level\":\"USER\",\"value\":\"$(cat "$st/user_policy_$u")\"}]"
    else echo '[{"level":"","value":""}]'; fi ;;
  "SHOW GRANTS TO ROLE "*) [[ -f "$st/grants_to.json" ]] || { echo "role does not exist" >&2; exit 1; }; cat "$st/grants_to.json" ;;
  "SHOW GRANTS OF ROLE "*) cat "$st/grants_of.json" 2>/dev/null || echo '[]' ;;
  "DESCRIBE NETWORK POLICY "*) cat "$st/desc.json" 2>/dev/null || { echo "does not exist" >&2; exit 1; } ;;
  *LOGIN_HISTORY*) cat "$st/blocked.json" 2>/dev/null || echo '[]' ;;
  "SHOW SERVICE CONTAINERS"*) echo '[{"container_name":"main"}]' ;;
  *GET_SERVICE_LOGS*) echo '[{"L":"2026-12-18 ERROR Incoming request with IP/Token 153.45.19.7 is not allowed to access Snowflake"}]' ;;
  "SHOW USER PROGRAMMATIC ACCESS TOKENS"*)
    printf '['; sep=""; for n in $(cat "$st/pats" 2>/dev/null); do printf '%s{"name":"%s"}' "$sep" "$n"; sep=","; done; echo ']' ;;
  *"ADD PROGRAMMATIC ACCESS TOKEN"*) echo AGENTS_TEST_INGRESS_PAT >> "$st/pats"; echo '[{"token_name":"AGENTS_TEST_INGRESS_PAT","token_secret":"tok-SECRET-123"}]' ;;
  *"REMOVE PROGRAMMATIC ACCESS TOKEN"*) n="${q##* }"; grep -vx "$n" "$st/pats" > "$st/p.tmp" || true; mv "$st/p.tmp" "$st/pats" ;;
  "SHOW GRANTS ON AGENT "*) cat "$st/agent_grants.json" 2>/dev/null || echo '[]' ;;
  "DESCRIBE AGENT "*) echo '[{"agent_spec":"{\"tools\":[]}"}]' ;;
  "GRANT "*|"CREATE ROLE "*) [[ "$q" == *MISSING_OBJ* ]] && { echo "does not exist" >&2; exit 1; } ;;
esac
exit 0
STUB
cat > "$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '173.245.48.0/20\n103.21.244.0/22\n'
STUB
chmod +x "$T/bin/snow" "$T/bin/curl"
export PATH="$T/bin:$PATH"
reset_state() { rm -rf "$T/state"; mkdir -p "$T/state"; : > "$T/calls.log"; : > "$T/sql.log"; }

# --- env_set ---
E="$T/app.env"
printf 'A=1\nSPCS_PAT=old\n' > "$E"
out="$(bash -c 'source "$1/env-write.sh"; ENV_SET_VAL="new value=x" env_set "$2" SPCS_PAT; ENV_SET_VAL="c" env_set "$2" C; echo "leak=${ENV_SET_VAL:-unset}"' _ "$L" "$E")"
check "env_set replaces in place" "$(cat "$E")" "SPCS_PAT=new value=x"
check "env_set appends a new key" "$(cat "$E")" "C=c"
check "env_set keeps other keys" "$(cat "$E")" "A=1"
expect_rc "env_set writes one SPCS_PAT" 1 "$(grep -c '^SPCS_PAT=' "$E")"
expect_rc "env_set leaves mode 600" 600 "$(stat -f '%Lp' "$E" 2>/dev/null || stat -c '%a' "$E")"
rc=0; bash -c 'source "$1/env-write.sh"; ENV_SET_VAL="$(false)" env_set "$2" SPCS_PAT' _ "$L" "$E" 2>/dev/null || rc=$?
expect_rc "env_set refuses an empty value (a failed command substitution)" 1 "$rc"
check "env_set kept the old value" "$(cat "$E")" "SPCS_PAT=new value=x"
bash -c 'source "$1/env-write.sh"; ENV_SET_VAL="" ENV_SET_ALLOW_EMPTY=1 env_set "$2" C' _ "$L" "$E"
expect_rc "ENV_SET_ALLOW_EMPTY=1 clears a key" 1 "$(grep -cx 'C=' "$E")"
check "ENV_SET_VAL does not outlive the call" "$out" "leak=unset"
rc=0; bash -c 'source "$1/env-write.sh"; ENV_SET_VAL=x env_set "$2" "BAD KEY"' _ "$L" "$E" 2>/dev/null || rc=$?
expect_rc "env_set refuses a bad key" 1 "$rc"
before="$(cat "$E")"
rc=0; PATH="$T/noawk:/usr/bin:/bin" bash -c 'awk() { return 1; }; export -f awk; source "$1/env-write.sh"; ENV_SET_VAL=x env_set "$2" A' _ "$L" "$E" 2>/dev/null || rc=$?
expect_rc "env_set fails when awk fails" 1 "$rc"
check "env_set leaves the file intact when awk fails" "$(cat "$E")" "$before"
expect_rc "env_set leaves no temp file behind" 0 "$(find "$T" -maxdepth 1 -name 'app.env.*' | wc -l | tr -d ' ')"
refute "env_set never puts the value in argv" "$(cat "$L/env-write.sh")" '"$3"'

# --- snow connection default ---
reset_state
printf 'SNOWFLAKE_ACCOUNT=org-myacct\nSNOWFLAKE_CONNECTION=azure\n' > "$T/conn.env"
bash -c 'source "$1/env.sh"; source "$1/snow.sh"; ENV_FILE="$2"; snow_sql -q "SELECT 1"; CONN=other snow_sql -q "SELECT 2"' _ "$L" "$T/conn.env" >/dev/null
check "snow_sql uses SNOWFLAKE_CONNECTION" "$(sed -n 1p "$T/calls.log")" "conn=azure"
check "-c (CONN) wins over SNOWFLAKE_CONNECTION" "$(sed -n 2p "$T/calls.log")" "conn=other"
: > "$T/calls.log"
bash -c 'source "$1/env.sh"; source "$1/snow.sh"; ENV_FILE=/dev/null; snow_sql -q "SELECT 1"' _ "$L" >/dev/null
check "no ENV_FILE key: snow default connection" "$(cat "$T/calls.log")" "conn=<default>"

# --- svc-policy ---
W="$T/set-svc-network-policy.sh"
cat > "$W" <<WRAP
#!/usr/bin/env bash
set -euo pipefail
ENV_FILE="$T/policy.env"; HOST_PREFIX=AGENTS_TEST; POLICY=AGENTS_TEST_INGRESS_POLICY; DEFAULT_USER=AGENTS_TEST_SVC
POLICY_COMMENT="Cloudflare + SPCS NAT egress for the test edge"; DEFAULT_SERVICE=AGENTS_TEST_APP_DB.PUBLIC.AGENTS_TEST
source "$L/svc-policy.sh"
svc_policy_main "\$@"
WRAP
printf 'SNOWFLAKE_ACCOUNT=org-myacct\nSNOWFLAKE_USER=ALICE\n' > "$T/policy.env"
reset_state
rc=0; out="$(bash "$W" --user ALICE 2>&1)" || rc=$?
expect_rc "svc-policy refuses a user outside AGENTS_TEST_" 1 "$rc"
check "svc-policy says why" "$out" "not a AGENTS_TEST_* user"
reset_state
rc=0; out="$(bash "$W" --nat-cidr 153.45.19.0/24 2>&1)" || rc=$?
expect_rc "svc-policy dry run exits 0" 0 "$rc"
check "dry run lists Cloudflare ranges" "$out" "'173.245.48.0/20'"
check "dry run adds --nat-cidr" "$out" "'153.45.19.0/24'"
check "dry run targets the service user" "$out" "ALTER USER AGENTS_TEST_SVC SET NETWORK_POLICY = AGENTS_TEST_INGRESS_POLICY"
check "service log refusal becomes a candidate" "$out" "service log refusal from 153.45.19.7: candidate 153.45.19.0/24"
refute "dry run runs no CREATE" "$(cat "$T/sql.log")" "CREATE NETWORK POLICY"
check "account checked before anything" "$out" "account MYACCT matches"
reset_state
echo '[{"CLIENT_IP":"20.1.2.3"}]' > "$T/state/blocked.json"
out="$(bash "$W" 2>&1)"
check "390422 candidate printed" "$out" "blocked login (390422) from 20.1.2.3: candidate 20.1.2.0/24"
refute "candidates are not added without --allow-observed" "$out" "'20.1.2.0/24'"
out="$(bash "$W" --allow-observed 2>&1)"
check "--allow-observed adds the candidate" "$out" "'20.1.2.0/24'"
reset_state
echo '[{"name":"ALLOWED_IP_LIST","value":"173.245.48.0/20,153.45.19.0/24,173.245.48.0/24"}]' > "$T/state/desc.json"
out="$(bash "$W" 2>&1)"
check "re-run keeps the existing NAT range" "$out" "'153.45.19.0/24'"
refute "subnets of a Cloudflare range are dropped" "$out" "'173.245.48.0/24'"
reset_state
rc=0; out="$(bash "$W" --nat-only --policy AGENTS_TEST_PORTAL_POLICY --user AGENTS_TEST_PORTAL_SVC 2>&1)" || rc=$?
expect_rc "--nat-only without a CIDR fails" 1 "$rc"
out="$(bash "$W" --nat-only --policy AGENTS_TEST_PORTAL_POLICY --user AGENTS_TEST_PORTAL_SVC --nat-cidr 153.45.19.0/24 2>&1)"
check "--nat-only keeps the NAT range" "$out" "ALLOWED_IP_LIST = ('153.45.19.0/24')"
refute "--nat-only drops Cloudflare" "$out" "173.245.48.0/20"
reset_state
echo '[{"name":"ALLOWED_IP_LIST","value":"173.245.48.0/20,103.21.244.0/22,153.45.19.0/24"}]' > "$T/state/desc.json"
out="$(bash "$W" --nat-only --policy AGENTS_TEST_PORTAL_POLICY --user AGENTS_TEST_PORTAL_SVC --nat-cidr 153.45.19.0/24 2>&1)"
check "--nat-only on a policy that holds Cloudflare keeps only the NAT" "$out" "ALLOWED_IP_LIST = ('153.45.19.0/24')"
refute "--nat-only strips Cloudflare ranges an earlier run added" "$out" "103.21.244.0/22"
reset_state
echo AGENTS_OTHER_POLICY > "$T/state/user_policy_AGENTS_TEST_SVC"
out="$(bash "$W" --apply 2>&1)"
check "a different user-level policy is left alone" "$out" "already has the user-level policy AGENTS_OTHER_POLICY"
refute "no ALTER when the user has another policy" "$(cat "$T/sql.log")" "SET NETWORK_POLICY"
out="$(bash "$W" --apply --replace --nat-cidr 153.45.19.0/24 2>&1)"
check "--replace applies" "$(cat "$T/sql.log")" "ALTER USER AGENTS_TEST_SVC SET NETWORK_POLICY = AGENTS_TEST_INGRESS_POLICY"
check "apply creates the policy" "$(cat "$T/sql.log")" "CREATE NETWORK POLICY IF NOT EXISTS AGENTS_TEST_INGRESS_POLICY"
printf 'SNOWFLAKE_ACCOUNT=org-otheracct\n' > "$T/policy.env"
reset_state
rc=0; out="$(bash "$W" --apply 2>&1)" || rc=$?
expect_rc "svc-policy refuses another account" 1 "$rc"
refute "nothing created in the wrong account" "$(cat "$T/sql.log")" "CREATE NETWORK POLICY"

# --- pat ---
P="$T/mint-svc-pat.sh"
cat > "$P" <<WRAP
#!/usr/bin/env bash
set -euo pipefail
ENV_FILE="$T/pat.env"; HOST_PREFIX=AGENTS_TEST; DEFAULT_USER=AGENTS_TEST_SVC; PAT_NAME=AGENTS_TEST_INGRESS_PAT
ROLE=AGENTS_TEST_USER; PAT_COMMENT='Test edge -> SPCS ingress'
source "$L/pat.sh"
pat_main "\$@"
WRAP
printf 'SNOWFLAKE_ACCOUNT=org-myacct\n' > "$T/pat.env"
reset_state
out="$(bash "$P" 2>&1)"
check "pat plan shows ROLE_RESTRICTION" "$out" "ROLE_RESTRICTION = 'AGENTS_TEST_USER'"
refute "pat plan mints nothing" "$(cat "$T/sql.log")" "ADD PROGRAMMATIC"
rc=0; bash "$P" --user ALICE >/dev/null 2>&1 || rc=$?
expect_rc "pat refuses a foreign user" 1 "$rc"
out="$(bash "$P" --apply 2>&1)"
check "pat mints" "$(cat "$T/sql.log")" "ALTER USER AGENTS_TEST_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_TEST_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_TEST_USER'"
check "pat saves SPCS_PAT" "$(cat "$T/pat.env")" "SPCS_PAT=tok-SECRET-123"
refute "pat never prints the token" "$out" "tok-SECRET-123"
expect_rc "pat .env mode 600" 600 "$(stat -f '%Lp' "$T/pat.env" 2>/dev/null || stat -c '%a' "$T/pat.env")"
rc=0; out="$(bash "$P" --apply 2>&1)" || rc=$?
expect_rc "pat refuses an existing token without --replace" 1 "$rc"
: > "$T/sql.log"
bash "$P" --apply --replace >/dev/null 2>&1
check "--replace removes the old token" "$(cat "$T/sql.log")" "REMOVE PROGRAMMATIC ACCESS TOKEN AGENTS_TEST_INGRESS_PAT"
rm -f "$T/state/pats"
rc=0; out="$(bash "$P" --apply 2>&1)" || rc=$?
expect_rc "stale SPCS_PAT (token gone) needs --replace" 1 "$rc"
check "stale SPCS_PAT is explained" "$out" "is stale"
echo AGENTS_TEST_EDGE > "$T/state/pats"
rc=0; out="$(bash "$P" --apply 2>&1)" || rc=$?
expect_rc "an earlier token name counts as existing" 1 "$rc"
check "the earlier name is named" "$out" "already has AGENTS_TEST_EDGE"
: > "$T/sql.log"
bash "$P" --apply --replace >/dev/null 2>&1
check "--replace removes the earlier name" "$(cat "$T/sql.log")" "REMOVE PROGRAMMATIC ACCESS TOKEN AGENTS_TEST_EDGE"
expect_rc "only the new token is left" "AGENTS_TEST_INGRESS_PAT" "$(cat "$T/state/pats")"
# --replace removes the old token first, so the ADD must not fail on the comment's or the role's text.
sed "s/PAT_COMMENT='Test edge -> SPCS ingress'/PAT_COMMENT=\"Bob's edge\"/" "$P" > "$T/pat-quote.sh"
reset_state; : > "$T/sql.log"
bash "$T/pat-quote.sh" --apply --replace >/dev/null 2>&1
check "pat doubles a quote in the comment" "$(cat "$T/sql.log")" "COMMENT = 'Bob''s edge'"
sed "s/ROLE=AGENTS_TEST_USER/ROLE='AGENTS_TEST_USER x'/" "$P" > "$T/pat-role.sh"
echo AGENTS_TEST_INGRESS_PAT > "$T/state/pats"; : > "$T/sql.log"
rc=0; bash "$T/pat-role.sh" --apply --replace >/dev/null 2>&1 || rc=$?
expect_rc "pat refuses a ROLE that is not an identifier" 1 "$rc"
refute "a bad ROLE removes no token" "$(cat "$T/sql.log")" "REMOVE PROGRAMMATIC"

# --- policy-detach ---
D="$T/detach.sh"
cat > "$D" <<WRAP
#!/usr/bin/env bash
set -euo pipefail
ENV_FILE=/dev/null
source "$L/log.sh"; source "$L/env.sh"; source "$L/snow.sh"; source "$L/policy-detach.sh"
detach_and_drop_policy "\$@"
WRAP
reset_state
printf 'AGENTS_TEST_E2E_USER\nAGENTS_TEST_SVC\n' > "$T/state/attached"; echo AGENTS_TEST_INGRESS_POLICY > "$T/state/attached_policy"
rc=0; out="$(bash "$D" AGENTS_TEST_INGRESS_POLICY AGENTS_TEST_ 2>&1)" || rc=$?
expect_rc "detach drops after unsetting our users" 0 "$rc"
check "unset the e2e user" "$(cat "$T/sql.log")" "ALTER USER AGENTS_TEST_E2E_USER UNSET NETWORK_POLICY"
check "unset the service user" "$(cat "$T/sql.log")" "ALTER USER AGENTS_TEST_SVC UNSET NETWORK_POLICY"
reset_state
printf 'ALICE\n' > "$T/state/attached"; echo AGENTS_TEST_INGRESS_POLICY > "$T/state/attached_policy"
rc=0; out="$(bash "$D" AGENTS_TEST_INGRESS_POLICY AGENTS_TEST_ TEST_E2E_ 2>&1)" || rc=$?
expect_rc "detach refuses someone else's user" 1 "$rc"
check "detach names the foreign user" "$out" "attached to user ALICE, which is not one of ours"
refute "never unsets a foreign user" "$(cat "$T/sql.log")" "ALTER USER ALICE"
reset_state
printf 'AGENTS_TEST_E2E_USER\n' > "$T/state/attached"; echo AGENTS_TEST_E2E_POLICY > "$T/state/attached_policy"
rc=0; out="$(bash "$D" AGENTS_TEST_INGRESS_POLICY AGENTS_TEST_ 2>&1)" || rc=$?
expect_rc "detach refuses when the user's own policy differs" 1 "$rc"
refute "keeps a user's other policy" "$(cat "$T/sql.log")" "UNSET NETWORK_POLICY"
reset_state
rc=0; bash "$D" "BAD;NAME" AGENTS_TEST_ >/dev/null 2>&1 || rc=$?
expect_rc "detach rejects a bad policy name" 1 "$rc"

# --- role-grants ---
G="$T/grants.sh"
cat > "$G" <<WRAP
#!/usr/bin/env bash
set -euo pipefail
ENV_FILE=/dev/null
source "$L/log.sh"; source "$L/env.sh"; source "$L/snow.sh"; source "$L/role-grants.sh"
"\$@"
WRAP
reset_state
cat > "$T/state/grants_to.json" <<'JSON'
[{"privilege":"USAGE","granted_on":"WAREHOUSE","name":"DEMO_WH"},
 {"privilege":"USAGE","granted_on":"CORTEX_AGENT","name":"SFAGTDEMO.AGENTS.SALES_AGENT"},
 {"privilege":"SELECT","granted_on":"SEMANTIC_VIEW","name":"SFAGTDEMO.PUBLIC.SALES_SV"},
 {"privilege":"USAGE","granted_on":"CORTEX_SEARCH_SERVICE","name":"SFAGTDEMO.PUBLIC.DOCS"},
 {"privilege":"USAGE","granted_on":"FUNCTION","name":"SFAGTDEMO.PUBLIC.\"LOOKUP(ID VARCHAR, N NUMBER):VARCHAR(16777216)\""},
 {"privilege":"USAGE","granted_on":"DATABASE_ROLE","name":"SFAGTDEMO.READER"},
 {"privilege":"READ","granted_on":"SECRET","name":"AGENTS_TEST_APP_DB.CONFIG.X"},
 {"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_TEST_APP_DB.PUBLIC.SVC.ALL_ENDPOINTS_USAGE"},
 {"privilege":"OWNERSHIP","granted_on":"TABLE","name":"SFAGTDEMO.PUBLIC.T"},
 {"privilege":"USAGE","granted_on":"DATABASE","name":"MISSING_OBJ"}]
JSON
echo '[{"granted_to":"USER","grantee_name":"AGENTS_TEST_E2E_USER"},{"granted_to":"ROLE","grantee_name":"SYSADMIN"}]' > "$T/state/grants_of.json"
bash "$G" save_role_grants AGENTS_TEST_USER "$T/backup/AGENTS_TEST_USER.sql" AGENTS_TEST_APP_DB >/dev/null 2>&1
B="$(cat "$T/backup/AGENTS_TEST_USER.sql")"
check "grants: warehouse" "$B" "GRANT USAGE ON WAREHOUSE DEMO_WH TO ROLE AGENTS_TEST_USER;"
check "grants: CORTEX_AGENT maps to AGENT" "$B" "GRANT USAGE ON AGENT SFAGTDEMO.AGENTS.SALES_AGENT TO ROLE AGENTS_TEST_USER;"
check "grants: semantic view" "$B" "GRANT SELECT ON SEMANTIC VIEW SFAGTDEMO.PUBLIC.SALES_SV TO ROLE AGENTS_TEST_USER;"
check "grants: search service" "$B" "GRANT USAGE ON CORTEX SEARCH SERVICE SFAGTDEMO.PUBLIC.DOCS TO ROLE AGENTS_TEST_USER;"
check "grants: function signature" "$B" "GRANT USAGE ON FUNCTION SFAGTDEMO.PUBLIC.LOOKUP(VARCHAR, NUMBER) TO ROLE AGENTS_TEST_USER;"
check "grants: database role" "$B" "GRANT DATABASE ROLE SFAGTDEMO.READER TO ROLE AGENTS_TEST_USER;"
check "grants: grantee user" "$B" "GRANT ROLE AGENTS_TEST_USER TO USER AGENTS_TEST_E2E_USER;"
check "grants: grantee role" "$B" "GRANT ROLE AGENTS_TEST_USER TO ROLE SYSADMIN;"
refute "grants: no secrets" "$B" "SECRET"
check "grants: the endpoint service role survives" "$B" "GRANT SERVICE ROLE AGENTS_TEST_APP_DB.PUBLIC.SVC!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_TEST_USER;"
refute "grants: nothing else in the host DB" "$B" "AGENTS_TEST_APP_DB.CONFIG"
refute "grants: no OWNERSHIP" "$B" "OWNERSHIP"
expect_rc "grants backup mode 600" 600 "$(stat -f '%Lp' "$T/backup/AGENTS_TEST_USER.sql" 2>/dev/null || stat -c '%a' "$T/backup/AGENTS_TEST_USER.sql")"
: > "$T/sql.log"
rc=0; out="$(bash "$G" replay_role_grants "$T/backup/AGENTS_TEST_USER.sql" 2>&1)" || rc=$?
expect_rc "replay reports a missing object" 1 "$rc"
check "replay ran the rest" "$(cat "$T/sql.log")" "GRANT ROLE AGENTS_TEST_USER TO USER AGENTS_TEST_E2E_USER"
check "replay names the failure" "$out" "failed: GRANT USAGE ON DATABASE MISSING_OBJ"
echo "DROP DATABASE X;" >> "$T/backup/AGENTS_TEST_USER.sql"
: > "$T/sql.log"
bash "$G" replay_role_grants "$T/backup/AGENTS_TEST_USER.sql" >/dev/null 2>&1 || true
refute "replay never runs a non-grant line" "$(cat "$T/sql.log")" "DROP DATABASE"
rm -f "$T/state/grants_to.json"
rc=0; bash "$G" save_role_grants AGENTS_GONE "$T/backup/gone.sql" >/dev/null 2>&1 || rc=$?
expect_rc "save_role_grants on a missing role returns 1" 1 "$rc"

# --- live-checks ---
C="$T/live.sh"
cat > "$C" <<WRAP
#!/usr/bin/env bash
set -euo pipefail
ENV_FILE="$T/live.env"; ERRORS=0
ok()   { echo "  ok    \$*"; }
warn() { echo "  warn  \$*"; }
fail() { echo "  FAIL  \$*"; ERRORS=\$((ERRORS+1)); }
source "$L/env.sh"; source "$L/snow.sh"; source "$L/live-checks.sh"
live_snowflake_checks "\$@"
echo "errors=\$ERRORS"
WRAP
printf 'SNOWFLAKE_ACCOUNT=org-myacct\n' > "$T/live.env"
reset_state
cat > "$T/state/grants_to.json" <<'JSON'
[{"privilege":"USAGE","granted_on":"AGENT","name":"SFAGTDEMO.AGENTS.SALES_AGENT"},
 {"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_TEST_APP_DB.PUBLIC.SVC.ALL_ENDPOINTS_USAGE"}]
JSON
echo AGENTS_TEST_INGRESS_POLICY > "$T/state/user_policy_AGENTS_TEST_SVC"
echo '[{"name":"ALLOWED_IP_LIST","value":"153.45.19.0/24"}]' > "$T/state/desc.json"
out="$(bash "$C" AGENTS_TEST_USER SFAGTDEMO.AGENTS.SALES_AGENT AGENTS_TEST_SVC AGENTS_TEST_APP_DB.PUBLIC.SVC 2>&1)"
check "live: clean role passes" "$out" "errors=0"
check "live: agent usage" "$out" "has USAGE on agent"
check "live: endpoint role" "$out" "holds a service role on"
check "live: policy" "$out" "uses network policy AGENTS_TEST_INGRESS_POLICY"
echo '[{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_TEST_APP_DB.CONFIG.X"}]' > "$T/state/grants_to.json"
rm -f "$T/state/user_policy_AGENTS_TEST_SVC"
out="$(bash "$C" AGENTS_TEST_USER SFAGTDEMO.AGENTS.SALES_AGENT AGENTS_TEST_SVC AGENTS_TEST_APP_DB.PUBLIC.SVC 2>&1)"
check "live: READ on a secret fails (G1 regression)" "$out" "holds grants on secret(s)"
check "live: failures reach the caller's counter" "$out" "errors=4"
printf 'SNOWFLAKE_ACCOUNT=org-otheracct\n' > "$T/live.env"
out="$(bash "$C" AGENTS_TEST_USER 2>&1)"
check "live: account mismatch fails" "$out" "snow connection is account MYACCT, .env says otheracct"
printf 'SNOWFLAKE_ACCOUNT=org-myacct\n' > "$T/live.env"
echo AGENTS_TEST_INGRESS_POLICY > "$T/state/user_policy_AGENTS_TEST_SVC"
echo '[{"name":"ALLOWED_IP_LIST","value":""},{"name":"ALLOWED_NETWORK_RULE_LIST","value":"[{\"fullyQualifiedRuleName\":\"DB.S.PL_RULE\"}]"}]' > "$T/state/desc.json"
echo '[]' > "$T/state/grants_to.json"
out="$(bash "$C" AGENTS_TEST_USER "" AGENTS_TEST_SVC 2>&1)"
check "live: a network-rule policy counts" "$out" "uses network policy AGENTS_TEST_INGRESS_POLICY"

# --- teardowns: a Worker delete that Cloudflare answers with 10090 ("does not exist") counts as done ---
for f in "$ROOT"/apps/*/scripts/teardown.sh; do
  grep -q "wrangler delete" "$f" || continue
  h="$(basename "$(dirname "$(dirname "$f")")")"
  if grep -q 'code: 10090' "$f"; then echo "ok   $h teardown treats Cloudflare 10090 as deleted"
  else echo "FAIL $h teardown fails on an already-deleted Worker (10090)"; FAILS=$((FAILS+1)); fi
done
WD="$(mktemp -d)"; mkdir -p "$WD/bin" "$WD/packages/tableau-edge"
snippet="$(grep -o "bash -c 'cd \"\$1/packages/tableau-edge\" && { out=.*' _" "$ROOT/apps/tableau/scripts/teardown.sh" | sed "s/^bash -c '//; s/' _\$//")"
printf '#!/usr/bin/env bash\necho "This Worker does not exist on this account. [code: 10090]" >&2\nexit 1\n' > "$WD/bin/npx"; chmod +x "$WD/bin/npx"
rc=0; PATH="$WD/bin:$PATH" bash -c "$snippet" _ "$WD" e2e-worker >/dev/null 2>&1 || rc=$?
expect_rc "Worker delete answered with 10090 succeeds" 0 "$rc"
printf '#!/usr/bin/env bash\necho "Authentication error [code: 10000]" >&2\nexit 1\n' > "$WD/bin/npx"
rc=0; PATH="$WD/bin:$PATH" bash -c "$snippet" _ "$WD" e2e-worker >/dev/null 2>&1 || rc=$?
expect_rc "Worker delete with another Cloudflare error still fails" 1 "$rc"
rm -rf "$WD"

# --- require_docker: a stopped daemon fails before anything is created ---
DK="$(mktemp -d)"; printf '#!/usr/bin/env bash\n[[ "$1" == info ]] && exit 1\nexit 0\n' > "$DK/docker"; chmod +x "$DK/docker"
rc=0; out="$(PATH="$DK:$PATH" bash -c 'source "$1/scripts/lib/preflight.sh"; require_docker' _ "$ROOT" 2>&1)" || rc=$?
expect_rc "require_docker fails when the daemon is down" 1 "$rc"
check "require_docker says how to start it" "$out" "Docker daemon is not running"
printf '#!/usr/bin/env bash\nexit 0\n' > "$DK/docker"
rc=0; PATH="$DK:$PATH" bash -c 'source "$1/scripts/lib/preflight.sh"; require_docker' _ "$ROOT" >/dev/null 2>&1 || rc=$?
expect_rc "require_docker passes when the daemon answers" 0 "$rc"
for f in "$ROOT"/apps/*/e2e/run-cycle.sh; do
  h="$(basename "$(dirname "$(dirname "$f")")")"
  grep -q '^require_docker$' "$f" && echo "ok   $h run-cycle checks Docker first" || { echo "FAIL $h run-cycle does not check Docker"; FAILS=$((FAILS+1)); }
done
rm -rf "$DK"

# --- e2e-agent.sh: the run's agent gets the shared agent's USAGE grants (snowflake-oauth tokens run as a host role) ---
R="$T/repo"; mkdir -p "$R/scripts/e2e" "$R/examples/superstore-360/sql"
cp -R "$L" "$R/scripts/lib"; cp "$ROOT/scripts/e2e/e2e-agent.sh" "$R/scripts/e2e/"
cp -R "$ROOT/examples/superstore-360/sql/e2e" "$R/examples/superstore-360/sql/"
reset_state
echo '[{"privilege":"OWNERSHIP","granted_to":"ROLE","grantee_name":"ACCOUNTADMIN"},{"privilege":"USAGE","granted_to":"ROLE","grantee_name":"AGENTS_TABLEAU_USER"},{"privilege":"USAGE","granted_to":"ROLE","grantee_name":"AGENTS_SIGMA_USER"}]' > "$T/state/agent_grants.json"
rc=0; out="$(ENV_FILE=/dev/null bash "$R/scripts/e2e/e2e-agent.sh" 1221q up --host tableau --roles EXTRA_ROLE 2>&1)" || rc=$?
expect_rc "e2e-agent up (stubbed)" 0 "$rc"
check "  grants --roles" "$(cat "$T/sql.log")" "GRANT USAGE ON AGENT SUPERSTORE.AGENTS.E2E_1221Q TO ROLE EXTRA_ROLE"
check "  copies the shared agent's USAGE" "$(cat "$T/sql.log")" "GRANT USAGE ON AGENT SUPERSTORE.AGENTS.E2E_1221Q TO ROLE AGENTS_TABLEAU_USER"
check "  copies every USAGE grantee" "$(cat "$T/sql.log")" "GRANT USAGE ON AGENT SUPERSTORE.AGENTS.E2E_1221Q TO ROLE AGENTS_SIGMA_USER"
refute "  not the owner" "$(cat "$T/sql.log")" "TO ROLE ACCOUNTADMIN"
echo '[{"privilege":"USAGE","granted_to":"ROLE","grantee_name":"BAD ROLE"}]' > "$T/state/agent_grants.json"
rm -rf "$R/apps"
rc=0; ENV_FILE=/dev/null bash "$R/scripts/e2e/e2e-agent.sh" 1221r up --host tableau >/dev/null 2>&1 || rc=$?
expect_rc "e2e-agent refuses a grantee that is not an identifier" 1 "$rc"

# --- every host's Path A service spec turns on the web chat features (Slack had none, so skills never showed) ---
for f in "$ROOT"/apps/*/service_spec.yml; do
  h="$(basename "$(dirname "$f")")"
  grep -qE '^[[:space:]]+FF_SKILLS: "true"' "$f" && echo "ok   $h service_spec.yml sets FF_SKILLS" || { echo "FAIL $h service_spec.yml does not set FF_SKILLS"; FAILS=$((FAILS+1)); }
done

echo
if (( FAILS )); then echo "${FAILS} check(s) failed"; exit 1; fi
echo "all checks passed"
