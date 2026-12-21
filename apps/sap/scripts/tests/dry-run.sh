#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax and real script runs against temp env files. Nothing live: no network,
# no Snowflake, Cloudflare or SAP call; every file a script writes lives in a temp dir.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/sap/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }

# --- static ---
boot="$(cat "$S/bootstrap-snowflake.sql")"
spec="$(cat "$ROOT/apps/sap/service_spec.yml")"
names="$(cat "$S/names.sh")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SAP_APP_DB.PUBLIC.IMAGE_REPO"
for r in "ROLE IF NOT EXISTS AGENTS_SAP_USER" "USER IF NOT EXISTS AGENTS_SAP_SVC" "COMPUTE POOL IF NOT EXISTS AGENTS_SAP_APP_POOL" \
         "EXTERNAL ACCESS INTEGRATION IF NOT EXISTS AGENTS_SAP_EAI"; do
  check "bootstrap CREATE $r" "$boot" "CREATE $r"
done
refute "bootstrap has no leftover host" "$boot" "ATLASSIAN"
refute "bootstrap has no state table (the server keeps no state)" "$boot" "STATE"
check "service_spec image repo" "$spec" "/public/image_repo/agents-sap-app"
check "service_spec ceiling kinds" "$spec" "SAP_WRITEBACK_KINDS: openApp,openUrl,setFilter,addNote,updateField,createDraft"
check "service_spec ceiling is off by default" "$spec" 'SAP_ALLOW_WRITEBACK: "false"'
check "service_spec maps ALLOWED_ORIGINS to ALLOWED_ORIGIN" "$spec" "envVarName: ALLOWED_ORIGIN"
refute "service_spec holds no literal credential" "$spec" "secret_string: "
for obj in $(grep -oE 'AGENTS_SAP_APP_DB\.CONFIG\.[A-Z_]+' <<<"$spec" | sort -u); do
  check "bootstrap creates $obj" "$boot" "CREATE SECRET IF NOT EXISTS $obj"
done
check "names.sh service" "$names" 'SAP_SERVICE="${SAP_DB}.PUBLIC.AGENTS_SAP"'
check "names.sh integration name" "$names" "SAP_OAUTH_INT=SAP_EDGE_OAUTH"
kinds="$(sed -n '/export const WRITEBACK_KINDS/,/\]/p' "$ROOT/packages/sap-server/src/config.ts" | grep -oE "'[A-Za-z]+'" | tr -d "'" | paste -sd, -)"
check "names.sh kinds match the server" "$names" "SAP_WRITEBACK_KINDS_ALL=\"$kinds\""
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
for f in "$S"/*.sh "$S"/tests/*.sh; do
  if bash -n "$f"; then echo "ok   syntax ${f#"$S"/}"; else echo "FAIL syntax ${f#"$S"/}"; FAILS=$((FAILS+1)); fi
done
for f in deploy-abap deploy-spcs deploy-edge set-edge-secrets fill-secrets setup-pse teardown; do
  check "$f.sh uses set -euo pipefail" "$(cat "$S/$f.sh")" "set -euo pipefail"
done
td="$(cat "$S/teardown.sh")"
check "teardown removes ABAP objects only behind --abap" "$td" "--abap) DO_ABAP=1"
check "teardown refuses users outside SFA_E2E_*" "$td" "SFA_E2E_*"
refute "teardown never deletes PFCG role tables directly" "$td" "agr_users"
refute "  nor agr_define rows" "$td" "DELETE FROM agr_define"
check "teardown prints the PFCG step for roles" "$td" "PFCG"
check "teardown needs --yes for down" "$td" "re-run with --yes"
check "teardown saves role grants before the drop" "$td" 'save_role_grants "$SAP_USER_ROLE"'
check "teardown drops the policy through detach_and_drop_policy" "$td" 'detach_and_drop_policy "$INGRESS_POLICY" AGENTS_SAP_'

# Shared libs: the wrappers carry only names; .env writes go through env_set; snow only through snow_sql.
pat="$(cat "$S/mint-svc-pat.sh")"; pol="$(cat "$S/set-svc-network-policy.sh")"
check "mint-svc-pat wraps scripts/lib/pat.sh" "$pat" 'pat_main "$@"'
check "  PAT name" "$pat" "PAT_NAME=AGENTS_SAP_INGRESS_PAT"
check "  role restriction" "$pat" 'ROLE="AGENTS_SAP_USER"'
check "  default user is the service user" "$pat" "DEFAULT_USER=AGENTS_SAP_SVC"
check "set-svc-network-policy wraps scripts/lib/svc-policy.sh" "$pol" 'svc_policy_main "$@"'
check "  default user is the service user" "$pol" "DEFAULT_USER=AGENTS_SAP_SVC"
check "  default service is the SAP service" "$pol" "DEFAULT_SERVICE=AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP"
check "  policy name" "$pol" "POLICY=AGENTS_SAP_INGRESS_POLICY"
refute "sap.sh has no env_set copy" "$(cat "$S/sap.sh")" "env_set()"
for f in "$S/set-edge-secrets.sh" "$S/setup-pse.sh" "$S/deploy-spcs.sh" "$ROOT/apps/sap/btp/deploy-btp.sh"; do
  check "${f#"$ROOT"/} sources env-write.sh" "$(cat "$f")" "scripts/lib/env-write.sh"
done
allsh="$(cat "$S"/*.sh "$ROOT/apps/sap/btp"/*.sh)"
refute "no script appends to the env file" "$allsh" '>> "$ENV_FILE"'
refute "no inline python .env writer" "$allsh" 'open(path, "w")'
raw="$(grep -nE '(^|[^a-z_.-])snow (sql|spcs)' "$S"/*.sh "$ROOT/apps/sap/btp"/*.sh | grep -vE '^[^:]+:[0-9]+:[[:space:]]*#' || true)"
expect_rc "no raw snow call (snow_sql / snow_registry_login only)" "" "$raw"

# --- real runs against a temp env (no network) ---
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ENVF="$T/.env"
cat > "$ENVF" <<ENV
SNOWFLAKE_ACCOUNT=acme-test
SAP_AUTH_MODE=external-oauth
SAP_BASE_URL=https://s4h.sap.example:44300
SAP_CLIENT=100
SAP_SID=S4H
SAP_EDGE_URL=https://edge.example
SPCS_BASE=https://spcs.example
SPCS_PAT=pat-not-a-secret
ALLOWED_ORIGIN=https://s4h.sap.example:44300
SAP_JWT_AUDIENCE=https://edge.example
SAP_USER_MAP={"S4H/100/ALICE":"ALICE_SF"}
SAP_DEPLOY_USER=DEPLOYER
SAP_DEPLOY_PASSWORD=not-a-secret
SAP_ABAP_PACKAGE=\$ZSFAGENTS
DEFAULT_AGENT_FQN=DB.SCH.AGENT
ENV
chmod 600 "$ENVF"

out="$(ENV_FILE="$ENVF" bash "$S/validate-env.sh" 2>&1 || true)"
check "validate-env flags a missing SAP_JWT_ISSUERS" "$out" "SAP_JWT_ISSUERS is empty"
check "validate-env accepts the SAP system keys" "$out" "ok    SAP_SID"
refute "validate-env never prints a secret" "$out" "pat-not-a-secret"
refute "validate-env never prints the deploy password" "$out" "not-a-secret-pw"

out="$(ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --generate-only 2>&1)"; rc=$?
expect_rc "set-edge-secrets --generate-only" 0 "$rc"
check "generated EDGE_SESSION_SECRET" "$out" "generated EDGE_SESSION_SECRET"
check "generated the issuer key" "$out" "generated issuer key"
refute "set-edge-secrets echoes no key" "$out" "BEGIN PRIVATE KEY"
check "keys saved to the env file" "$(grep -c '^SAP_OAUTH_PRIVATE_KEY=' "$ENVF")" "1"
[[ "$(stat -f '%Lp' "$ENVF" 2>/dev/null || stat -c '%a' "$ENVF")" == 600 ]] && echo "ok   env file stays 0600" || { echo "FAIL env file mode"; FAILS=$((FAILS+1)); }
out="$(ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --print-public-key 2>&1)"; rc=$?
expect_rc "set-edge-secrets --print-public-key" 0 "$rc"
check "prints a public key" "$out" "BEGIN PUBLIC KEY"
refute "prints no private key" "$out" "PRIVATE KEY"
out="$(ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --rotate-key 2>&1)"; rc=$?
expect_rc "set-edge-secrets --rotate-key" 0 "$rc"
check "rotation keeps the old key as previous" "$(grep -c '^SAP_OAUTH_PREVIOUS_PRIVATE_KEY=.' "$ENVF")" "1"
out="$(ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --drop-previous-key 2>&1)"; rc=$?
expect_rc "set-edge-secrets --drop-previous-key" 0 "$rc"
check "--drop-previous-key clears it" "$(grep -c '^SAP_OAUTH_PREVIOUS_PRIVATE_KEY=.' "$ENVF")" "0"

out="$(ENV_FILE="$ENVF" bash "$S/fill-secrets.sh" 2>&1 || true)"
check "fill-secrets dry run lists the keys" "$out" "set   DEFAULT_AGENT_FQN"
check "fill-secrets dry run writes nothing" "$out" "dry run"
refute "fill-secrets shows no value" "$out" "DB.SCH.AGENT"

out="$(ENV_FILE="$ENVF" TEST_ENV="$T/absent" bash "$S/deploy-abap.sh" --create --e2e-users --dry-run 2>&1 || true)"
check "deploy-abap needs .env.test for --e2e-users" "$out" "--e2e-users needs"
out="$(ENV_FILE="$ENVF" bash "$S/deploy-abap.sh" --create --dry-run 2>&1)"; rc=$?
expect_rc "deploy-abap --dry-run" 0 "$rc"
check "deploy-abap plans the ICF node" "$out" "ICF node /sap/bc/zsfagents"
check "deploy-abap names the package" "$out" 'package $ZSFAGENTS on client 100'

set +e
bash "$S/teardown.sh" down >/dev/null 2>&1; expect_rc "teardown down without --yes is refused" 1 "$?"
bash "$S/deploy-abap.sh" --bogus >/dev/null 2>&1; expect_rc "deploy-abap rejects an unknown flag" 1 "$?"
ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --bogus >/dev/null 2>&1; expect_rc "set-edge-secrets rejects an unknown flag" 1 "$?"
set -e

# --- stateful stubs: snow answers from $ST, docker prints a digest, npx fails with NPX_FAIL=1, curl times out on the
# SAP system, python3 stands in for adt.py (and runs the real interpreter for everything else) ---
SB="$T/sbin"; ST="$T/st"; mkdir -p "$SB" "$ST"
REAL_PY="$(command -v python3)"
cat > "$SB/snow" <<STUB
#!/usr/bin/env bash
T="$T"
STUB
cat >> "$SB/snow" <<'STUB'
echo "$*" >> "$T/snow.log"
q=""; f=""
while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; -f) f="$2"; shift 2 ;; *) shift ;; esac; done
[[ -z "$f" ]] || cat "$f" >> "$T/sql.log"
[[ -z "$q" ]] || echo "$q" >> "$T/sql.log"
st="$T/st"
case "$q" in
  "SELECT CURRENT_ACCOUNT_NAME()"*) echo '[{"A":"ACCT"}]' ;;
  "SHOW SERVICES LIKE"*) if [[ -f "$st/service" ]]; then echo '[{"name":"AGENTS_SAP"}]'; else echo '[]'; fi ;;
  "SHOW IMAGE REPOSITORIES"*) echo '[{"name":"IMAGE_REPO","repository_url":"registry.example/agents_sap_app_db/public/image_repo"}]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW ENDPOINTS"*) echo '[{"name":"api","ingress_url":"abc123-org-acct.snowflakecomputing.app"}]' ;;
  "DESCRIBE SERVICE"*) cat "$T/describe.json" ;;
  "SHOW ROLES LIKE"*) if [[ -f "$st/role" ]]; then echo '[{"name":"AGENTS_SAP_USER"}]'; else echo '[]'; fi ;;
  "SHOW GRANTS TO ROLE"*) [[ -f "$st/grants_fail" ]] && exit 1; cat "$st/grants.json" 2>/dev/null || echo '[]' ;;
  "SHOW GRANTS OF ROLE"*) echo '[{"granted_to":"USER","grantee_name":"ALICE_SF"}]' ;;
  "DROP ROLE IF EXISTS "*) rm -f "$st/role" ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    if grep -qx "${q##* }" "$st/attached" 2>/dev/null; then echo '[{"level":"USER","value":"AGENTS_SAP_INGRESS_POLICY"}]'
    else echo '[{"level":"","value":""}]'; fi ;;
  "SHOW NETWORK POLICIES LIKE"*) if [[ -f "$st/policy" ]]; then echo '[{"name":"AGENTS_SAP_INGRESS_POLICY"}]'; else echo '[]'; fi ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(head -1 "$st/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then echo "001492 (42601): Network policy cannot be dropped because it is attached to USER with name $u." >&2; exit 1; fi
    rm -f "$st/policy" ;;
  "ALTER USER "*" UNSET NETWORK_POLICY")
    u="${q#ALTER USER }"; u="${u%% *}"; { grep -vx "$u" "$st/attached" || true; } > "$st/a.tmp"; mv "$st/a.tmp" "$st/attached" ;;
  "DESCRIBE NETWORK POLICY "*|*LOGIN_HISTORY*|"SHOW SERVICE CONTAINERS"*|"SHOW USER PROGRAMMATIC ACCESS TOKENS"*) echo '[]' ;;
esac
exit 0
STUB
printf '#!/usr/bin/env bash\n[[ "$1" == push ]] && echo "latest: digest: sha256:%s size: 1"\nexit 0\n' \
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" > "$SB/docker"
printf '#!/usr/bin/env bash\n[[ "${NPX_FAIL:-0}" == 1 ]] && exit 1\nexit 0\n' > "$SB/npx"
# curl: Cloudflare's list for the policy script; the SAP system's ICF times out (exit 28, code 000); nothing for the rest.
cat > "$SB/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *cloudflare.com/ips-v4*) printf '173.245.48.0/20\n103.21.244.0/22\n' ;;
  *"-K -"*zsfagents*) cat >/dev/null; printf 000; exit 28 ;;
  *zsfagents*) printf 000; exit 28 ;;
esac
exit 0
STUB
# python3: adt.py's run (sapx) and the ADT here-doc client (adtx) answer from $ST/abap ("kind:name" lines); every
# ABAP source sent is logged to abap.log. Anything else runs the real interpreter.
cat > "$SB/python3" <<STUB
#!/usr/bin/env bash
T="$T"; REAL_PY="$REAL_PY"
STUB
cat >> "$SB/python3" <<'STUB'
if [[ "${2:-}" == */adt.py && "${3:-}" == run ]]; then
  src="$6"; kind="${7#KIND=}"; name="${8#NAME=}"
  cat "$src" >> "$T/abap.log"
  if grep -q 'BAPI_USER_DELETE' "$src"; then
    { grep -vx "$kind:$name" "$T/st/abap" || true; } > "$T/st/abap.tmp"; mv "$T/st/abap.tmp" "$T/st/abap"; echo deleted
  elif grep -qx "$kind:$name" "$T/st/abap" 2>/dev/null; then echo exists
  else echo missing; fi
  exit 0
fi
if [[ "${2:-}" == - && "${7:-}" == */adt.py ]]; then cat >/dev/null; exit 1; fi
exec "$REAL_PY" "$@"
STUB
chmod +x "$SB"/*
reset_st() { rm -rf "$ST"; mkdir -p "$ST"; : > "$T/snow.log"; : > "$T/sql.log"; : > "$T/abap.log"; }
SPATH="$SB:$PATH"
"$REAL_PY" -c 'import json,sys; print(json.dumps([{"spec": "spec:\n  containers:\n  - name: app\n    image: \"/db/public/image_repo/agents-sap-app:latest\"\n    env:\n      SAP_AUTH_MODE: external-oauth\n      SAP_ALLOW_WRITEBACK: \"false\"\n      SAP_WRITEBACK_KINDS: \"\"\n      SAP_ALLOW_RECORD_CONTEXT: \"true\"\n"}]))' > "$T/describe.json"
SECRET="pat-not-a-secret"
leaks() { if grep -qF -- "$SECRET" <<<"$2"; then echo "FAIL $1 echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   $1 never echoes secrets"; fi; }
D="$T/.env.deploy"
{ grep -vE '^(SPCS_BASE|SNOWFLAKE_ACCOUNT)=' "$ENVF"
  echo "SNOWFLAKE_ACCOUNT=org-acct"; echo "SNOWFLAKE_CONNECTION=dryconn"; echo "SNOWFLAKE_USER=SOMEONE_ELSE"; } > "$D"
chmod 600 "$D"
set +e

# mint-svc-pat (scripts/lib/pat.sh)
reset_st
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/mint-svc-pat.sh" --replace 2>&1)"; expect_rc "mint-svc-pat plan" 0 "$?"
check "  plans AGENTS_SAP_INGRESS_PAT with ROLE_RESTRICTION" "$out" "ADD PROGRAMMATIC ACCESS TOKEN AGENTS_SAP_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_SAP_USER'"
check "  on AGENTS_SAP_SVC" "$out" "ALTER USER AGENTS_SAP_SVC"
refute "  plan mints nothing" "$(cat "$T/sql.log")" "ADD PROGRAMMATIC"
leaks "mint-svc-pat" "$out"
PATH="$SPATH" ENV_FILE="$D" bash "$S/mint-svc-pat.sh" >/dev/null 2>&1; expect_rc "mint-svc-pat refuses a set SPCS_PAT without --replace" 1 "$?"
PATH="$SPATH" ENV_FILE="$D" bash "$S/mint-svc-pat.sh" --user ALICE --replace >/dev/null 2>&1; expect_rc "mint-svc-pat refuses a user outside AGENTS_SAP_" 1 "$?"

# set-svc-network-policy (scripts/lib/svc-policy.sh): the service user, never SNOWFLAKE_USER from .env
reset_st
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/set-svc-network-policy.sh" --nat-cidr 153.45.19.0/24 2>&1)"; expect_rc "set-svc-network-policy dry run" 0 "$?"
check "  targets AGENTS_SAP_SVC" "$out" "ALTER USER AGENTS_SAP_SVC SET NETWORK_POLICY = AGENTS_SAP_INGRESS_POLICY"
check "  adds --nat-cidr" "$out" "'153.45.19.0/24'"
refute "  ignores SNOWFLAKE_USER" "$out" "SOMEONE_ELSE"
check "  uses SNOWFLAKE_CONNECTION" "$(cat "$T/snow.log")" "-c dryconn"
refute "  dry run creates nothing" "$(cat "$T/sql.log")" "CREATE NETWORK POLICY"

# fill-secrets --apply goes through snow_sql (SNOWFLAKE_CONNECTION)
reset_st
PATH="$SPATH" ENV_FILE="$D" bash "$S/fill-secrets.sh" --apply >/dev/null 2>&1; expect_rc "fill-secrets --apply (stubbed)" 0 "$?"
check "  uses SNOWFLAKE_CONNECTION" "$(cat "$T/snow.log")" "-c dryconn"
check "  writes the secrets" "$(cat "$T/sql.log")" "ALTER SECRET AGENTS_SAP_APP_DB.CONFIG.DEFAULT_AGENT_FQN"

# deploy-spcs --create: validate warns (SPCS_BASE, SAP_JWT_ISSUERS), grants the endpoint, writes SPCS_BASE, skips the smoke test
reset_st
out="$(PATH="$SPATH" NPX_FAIL=1 ENV_FILE="$D" INGRESS_TIMEOUT_SECS=0 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)"; expect_rc "deploy-spcs --create without SPCS_BASE" 0 "$?"
check "  validate-env only warns about SPCS_BASE" "$out" "SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"
check "  and about SAP_JWT_ISSUERS" "$out" "warn  SAP_JWT_ISSUERS is empty"
sql="$(cat "$T/sql.log")"
check "  creates the service" "$sql" "CREATE SERVICE AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP"
check "  grants the endpoint to AGENTS_SAP_USER" "$sql" "GRANT SERVICE ROLE AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SAP_USER"
check "  writes SPCS_BASE" "$(cat "$D")" "SPCS_BASE=https://abc123-org-acct.snowflakecomputing.app"
expect_rc "  one SPCS_BASE line" 1 "$(grep -c '^SPCS_BASE=' "$D")"
check "  skips the smoke test before the edge is deployed" "$out" "smoke test skipped: the edge is not deployed yet"
refute "  every snow call has the connection" "$(grep -v -- '-c dryconn' "$T/snow.log" || true)" "sql"
check "  registry login has the connection" "$(cat "$T/snow.log")" "spcs image-registry login -c dryconn"
leaks "deploy-spcs --create" "$out"
ENV_SET_VAL="https://old.example.app" bash -c 'source "$1/scripts/lib/env-write.sh"; env_set "$2" SPCS_BASE' _ "$ROOT" "$D"
reset_st
out="$(PATH="$SPATH" ENV_FILE="$D" INGRESS_TIMEOUT_SECS=0 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)"; expect_rc "deploy-spcs --create replaces a stale SPCS_BASE (exit 0)" 0 "$?"
refute "  the stale SPCS_BASE is gone" "$(cat "$D")" "SPCS_BASE=https://old.example.app"
# A roll validates fully, so the edge's issuers must be set by now.
ENV_SET_VAL='{"sap:S4H/100":{"keys":[{"kid":"k1","publicKey":"-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----"}]}}' \
  bash -c 'source "$1/scripts/lib/env-write.sh"; env_set "$2" SAP_JWT_ISSUERS' _ "$ROOT" "$D"
reset_st; touch "$ST/service"
out="$(PATH="$SPATH" SKIP_SMOKE=1 ENV_FILE="$D" bash "$S/deploy-spcs.sh" --no-build --update-env 2>&1)"; expect_rc "deploy-spcs --update-env (roll)" 0 "$?"
check "  SKIP_SMOKE=1 skips the smoke test" "$out" "smoke test skipped (SKIP_SMOKE=1)"
check "  replaces SPCS_BASE" "$(cat "$D")" "SPCS_BASE=https://abc123-org-acct.snowflakecomputing.app"
check "  roll alters the service" "$(cat "$T/sql.log")" "ALTER SERVICE AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP FROM SPECIFICATION"
check "  roll grants the endpoint again" "$(cat "$T/sql.log")" "GRANT SERVICE ROLE AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SAP_USER"
check "  as SYSADMIN" "$(grep 'ALL_ENDPOINTS_USAGE' "$T/snow.log")" "--role SYSADMIN"
E="$T/.env.noedge"; { grep -v '^SAP_EDGE_URL=' "$D"; echo "SAP_EDGE_URL="; } > "$E"; chmod 600 "$E"
reset_st; touch "$ST/service"
out="$(PATH="$SPATH" ENV_FILE="$E" bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)"; expect_rc "deploy-spcs roll without SAP_EDGE_URL" 0 "$?"
check "  skips the smoke test" "$out" "smoke test skipped: SAP_EDGE_URL is empty"
reset_st; touch "$ST/service"
out="$(PATH="$SPATH" SMOKE_WAIT_S=0 ENV_FILE="$D" bash "$S/deploy-spcs.sh" --no-build 2>&1)"
check "  runs the smoke test once the Worker exists" "$out" "Smoke test"
expect_rc "  smoke test checks READY with SNOWFLAKE_CONNECTION" 2 "$(grep -c 'dryconn.*GET_SERVICE_STATUS' "$T/snow.log")"
check "  smoke test explains an ICF timeout" "$out" "egress IP is probably not on the SAP system's allowlist"

# validate-env --live: the SAP probe timeout, and the shared Snowflake checks
reset_st
echo '[{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_SAP_APP_DB.CONFIG.SNOWFLAKE_PAT"}]' > "$ST/grants.json"
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/validate-env.sh" --live 2>&1)"
check "validate-env --live explains an ICF timeout" "$out" "egress IP is probably not on the system's allowlist"
check "  checks the account" "$out" "snow connection is account ACCT"
check "  flags a secret grant on AGENTS_SAP_USER" "$out" "AGENTS_SAP_USER holds grants on secret(s)"
check "  flags a missing endpoint grant" "$out" "holds no service role on AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP"
check "  checks AGENTS_SAP_SVC's policy" "$out" "AGENTS_SAP_SVC has no user-level network policy"
check "  with SNOWFLAKE_CONNECTION" "$(cat "$T/snow.log")" "-c dryconn"
leaks "validate-env --live" "$out"
refute "  never prints the deploy password" "$out" "not-a-secret"

# teardown: grant backup before DROP ROLE, --drop-ingress-policy, the PFCG role step
G="$T/grants"
reset_st; touch "$ST/role" "$ST/policy"; echo AGENTS_SAP_SVC > "$ST/attached"
echo '[{"privilege":"USAGE","granted_on":"DATABASE","name":"SALES_DB"},{"privilege":"USAGE","granted_on":"SCHEMA","name":"AGENTS_SAP_APP_DB.PUBLIC"}]' > "$ST/grants.json"
out="$(PATH="$SPATH" ENV_FILE="$D" GRANTS_DIR="$G" bash "$S/teardown.sh" plan --keep-worker --drop-ingress-policy 2>&1)"
check "teardown plan lists the ingress policy" "$out" "exists   network policy AGENTS_SAP_INGRESS_POLICY"
check "  plans the grant backup" "$out" "save its grants to apps/sap/.teardown/AGENTS_SAP_USER.sql"
out="$(PATH="$SPATH" ENV_FILE="$D" GRANTS_DIR="$G" bash "$S/teardown.sh" plan --keep-worker 2>&1)"
refute "  leaves the policy without the flag" "$out" "network policy"
out="$(PATH="$SPATH" ENV_FILE="$D" GRANTS_DIR="$G" bash "$S/teardown.sh" down --yes --keep-worker --drop-ingress-policy 2>&1)"; expect_rc "teardown down --drop-ingress-policy" 0 "$?"
sql="$(cat "$T/sql.log")"
check "  unsets the policy from the service user" "$sql" "ALTER USER AGENTS_SAP_SVC UNSET NETWORK_POLICY"
check "  drops the policy" "$sql" "DROP NETWORK POLICY IF EXISTS AGENTS_SAP_INGRESS_POLICY"
check "  drops the role" "$sql" "DROP ROLE IF EXISTS AGENTS_SAP_USER"
expect_rc "  saves the grants before DROP ROLE" 1 "$(awk '/SHOW GRANTS TO ROLE AGENTS_SAP_USER/{s=NR} /DROP ROLE/{d=NR} END{print (s && d > s) ? 1 : 0}' "$T/sql.log")"
check "  backup keeps grants outside the app database" "$(cat "$G/AGENTS_SAP_USER.sql" 2>/dev/null)" "GRANT USAGE ON DATABASE SALES_DB TO ROLE AGENTS_SAP_USER;"
refute "  backup skips the app database" "$(cat "$G/AGENTS_SAP_USER.sql" 2>/dev/null)" "AGENTS_SAP_APP_DB"
check "  backup keeps the role's users" "$(cat "$G/AGENTS_SAP_USER.sql" 2>/dev/null)" "GRANT ROLE AGENTS_SAP_USER TO USER ALICE_SF;"
expect_rc "  backup is mode 600" 600 "$(stat -f '%Lp' "$G/AGENTS_SAP_USER.sql" 2>/dev/null || stat -c '%a' "$G/AGENTS_SAP_USER.sql")"
check "  names the replay" "$out" "role-grants.sh replay --host sap"
refute "  no longer says the policy is left" "$out" "ingress network policy AGENTS_SAP_INGRESS_POLICY (--drop-ingress-policy"
reset_st; touch "$ST/role" "$ST/grants_fail"
out="$(PATH="$SPATH" ENV_FILE="$D" GRANTS_DIR="$G" bash "$S/teardown.sh" down --yes --keep-worker 2>&1)"; expect_rc "teardown keeps the role when the backup fails" 1 "$?"
refute "  no DROP ROLE" "$(cat "$T/sql.log")" "DROP ROLE"
reset_st; touch "$ST/policy"; echo ALICE > "$ST/attached"
out="$(PATH="$SPATH" ENV_FILE="$D" GRANTS_DIR="$G" bash "$S/teardown.sh" down --yes --keep-worker --drop-ingress-policy 2>&1)"; expect_rc "teardown refuses when a foreign user carries the policy" 1 "$?"
refute "  never unsets a foreign user" "$(cat "$T/sql.log")" "ALTER USER ALICE"
PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" plan --keep-snowflake --drop-ingress-policy >/dev/null 2>&1; expect_rc "teardown --drop-ingress-policy needs the Snowflake step" 1 "$?"
# --abap: users are deleted; PFCG roles are not, and down fails until they are gone.
reset_st; printf 'role:ZSFAGENTS_USER\nuser:SFA_E2E_AGT\n' > "$ST/abap"
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" plan --abap --keep-worker --keep-snowflake 2>&1)"
check "teardown --abap plan marks the role manual" "$out" "manual: delete role ZSFAGENTS_USER in PFCG"
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" down --yes --abap --keep-worker --keep-snowflake 2>&1)"; expect_rc "teardown --abap fails while a PFCG role exists" 1 "$?"
check "  prints the PFCG step" "$out" "run transaction PFCG"
check "  with Role > Delete" "$out" "Role > Delete"
check "  and the transport" "$out" "transport request"
refute "  sends no agr_* delete" "$(cat "$T/abap.log")" "DELETE FROM agr_"
check "  checks the role read-only" "$(cat "$T/abap.log")" "SELECT SINGLE agr_name FROM agr_define"
refute "  the e2e user is deleted" "$(cat "$ST/abap")" "user:SFA_E2E_AGT"
check "  the role is still there (not deleted by the script)" "$(cat "$ST/abap")" "role:ZSFAGENTS_USER"
: > "$ST/abap"   # the admin deleted the role in PFCG
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" down --yes --abap --keep-worker --keep-snowflake 2>&1)"; expect_rc "teardown --abap succeeds once the role is gone" 0 "$?"
set -e

echo
[[ "$FAILS" == 0 ]] && { echo "all checks passed"; exit 0; }
echo "$FAILS check(s) failed"; exit 1
