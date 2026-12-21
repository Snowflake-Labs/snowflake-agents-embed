#!/usr/bin/env bash
# Offline checks for the Power BI scripts: static checks on the SQL and packager, then the PAT and policy wrappers,
# set-edge-secrets, fill-dev-secrets, validate-env, deploy-spcs --create and teardown.sh against stub snow, curl,
# npx and docker. Runs a temp copy of the scripts, so the real apps/powerbi/.env is never read or written.
#   bash apps/powerbi/scripts/tests/dry-run.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
FAILS=0
check() {
  if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi
}
refute() {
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

boot="$(cat "$ROOT/apps/powerbi/scripts/bootstrap-dev-spcs.sql")"
check "bootstrap creates image repo" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_POWERBI_DB.PUBLIC.POWERBI_IMAGE_REPO"
svc="$(cat "$ROOT/apps/powerbi/scripts/create-dev-service.sql")"
check "create-dev-service is SYSADMIN" "$svc" "USE ROLE SYSADMIN"
check "create-dev-service image path" "$svc" "/agents_powerbi_db/public/powerbi_image_repo/agents-powerbi:latest"
for s in validate-env deploy-spcs push-dev-image fill-dev-secrets set-edge-secrets deploy-edge smoke-test package-visual \
         mint-svc-pat set-svc-network-policy teardown; do
  f="$ROOT/apps/powerbi/scripts/$s.sh"
  if [[ -x "$f" ]] && bash -n "$f"; then echo "ok   $s.sh"; else echo "FAIL $s.sh"; FAILS=$((FAILS+1)); fi
done
pk="$(cat "$ROOT/apps/powerbi/scripts/package-visual.sh")"
check "package-visual stamps edge URL" "$pk" "POWERBI_EDGE_URL"
pat_src="$(cat "$ROOT/apps/powerbi/scripts/mint-svc-pat.sh")"
check "pat wrapper sources scripts/lib/pat.sh" "$pat_src" 'scripts/lib/pat.sh'
check "pat ROLE_RESTRICTION role" "$pat_src" 'ROLE="AGENTS_POWERBI_USER"'
check "policy wrapper sources scripts/lib/svc-policy.sh" "$(cat "$ROOT/apps/powerbi/scripts/set-svc-network-policy.sh")" 'scripts/lib/svc-policy.sh'
refute "set-edge-secrets has no >> append" "$(cat "$ROOT/apps/powerbi/scripts/set-edge-secrets.sh")" '>> "$ENV_FILE"'
# Every snow call goes through scripts/lib/snow.sh (SNOWFLAKE_CONNECTION applies).
for s in deploy-spcs fill-dev-secrets push-dev-image validate-env teardown; do
  body="$(grep -vE '^[[:space:]]*(#|--|echo )' "$ROOT/apps/powerbi/scripts/$s.sh")"
  if grep -qE '(^|[^_[:alnum:]])snow (sql|spcs)|^snow_sql\(\)|^snow_registry_login\(\)' <<<"$body"; then
    echo "FAIL $s.sh defines or calls snow directly"; FAILS=$((FAILS+1))
  else echo "ok   $s.sh uses scripts/lib/snow.sh"; fi
done

# --- temp copy and stubs ---
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/apps/powerbi" "$T/scripts" "$T/packages/powerbi-edge" "$T/bin" "$T/state"
cp -R "$ROOT/apps/powerbi/scripts" "$T/apps/powerbi/scripts"
cp "$ROOT/apps/powerbi/service_spec.yml" "$T/apps/powerbi/service_spec.yml"
cp -R "$ROOT/scripts/lib" "$T/scripts/lib"
: > "$T/calls.log"; : > "$T/sql.log"
cat > "$T/bin/snow" <<STUB
#!/usr/bin/env bash
T="$T"
STUB
cat >> "$T/bin/snow" <<'STUB'
st="$T/state"
echo "snow $*" >> "$T/calls.log"
q=""; f=""; a=("$@")
for ((i=0; i<${#a[@]}; i++)); do [[ "${a[i]}" == -q ]] && q="${a[i+1]}"; [[ "${a[i]}" == -f ]] && f="${a[i+1]}"; done
if [[ -n "$f" ]]; then
  cat "$f" >> "$T/applied.sql"
  grep -q '^CREATE SERVICE' "$f" && touch "$st/service"
  exit 0
fi
echo "$q" >> "$T/sql.log"
has() { [[ -f "$st/$1" ]]; }
case "$q" in
  *CURRENT_ACCOUNT_NAME*) echo "[{\"A\":\"${STUB_ACCOUNT:-PBIACCT}\"}]" ;;
  "SHOW SERVICES LIKE "*) has service && echo '[{"name":"AGENTS_POWERBI"}]' || echo '[]' ;;
  "SHOW IMAGE REPOSITORIES"*) echo '[{"name":"POWERBI_IMAGE_REPO","repository_url":"org-pbiacct.registry.snowflakecomputing.com/agents_powerbi_db/public/powerbi_image_repo"}]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW ENDPOINTS IN SERVICE "*) echo '[{"name":"https","ingress_url":"pbi123-org-pbiacct.snowflakecomputing.app"}]' ;;
  "SHOW NETWORK POLICIES LIKE "*) has policy && echo '[{"name":"AGENTS_POWERBI_INGRESS_POLICY"}]' || echo '[]' ;;
  "SHOW EXTERNAL ACCESS INTEGRATIONS LIKE "*) has eai && echo '[{"name":"AGENTS_POWERBI_EAI"}]' || echo '[]' ;;
  "SHOW COMPUTE POOLS LIKE "*) has pool && echo '[{"name":"AGENTS_POWERBI_POOL"}]' || echo '[]' ;;
  "SHOW USERS LIKE "*) has user && echo '[{"name":"AGENTS_POWERBI_SVC"}]' || echo '[]' ;;
  "SHOW ROLES LIKE "*) has role && echo '[{"name":"AGENTS_POWERBI_USER"}]' || echo '[]' ;;
  "SHOW DATABASES LIKE "*) has db && echo '[{"name":"AGENTS_POWERBI_DB"}]' || echo '[]' ;;
  "SHOW GRANTS TO ROLE "*) has role || exit 1; echo '[{"privilege":"USAGE","granted_on":"AGENT","name":"SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT"},{"privilege":"USAGE","granted_on":"WAREHOUSE","name":"DEMO_WH"},{"privilege":"USAGE","granted_on":"SCHEMA","name":"AGENTS_POWERBI_DB.PUBLIC"},{"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI.ALL_ENDPOINTS_USAGE"}]' ;;
  "SHOW GRANTS OF ROLE "*) echo '[{"granted_to":"USER","grantee_name":"ALICE_PBI_VIEWER"}]' ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(cat "$st/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then printf '001492 (42601): Network policy %s cannot be dropped because it is attached to USER with name %s.\n' "${q##* }" "$u" >&2; exit 1; fi
    rm -f "$st/policy" ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    if [[ -s "$st/attached" ]]; then echo '[{"level":"USER","value":"AGENTS_POWERBI_INGRESS_POLICY"}]'
    elif has svc_policy && [[ "${q##* }" == AGENTS_POWERBI_SVC ]]; then echo '[{"level":"USER","value":"AGENTS_POWERBI_INGRESS_POLICY"}]'
    else echo '[{"level":"","value":""}]'; fi ;;
  "ALTER USER "*" UNSET NETWORK_POLICY") : > "$st/attached" ;;
  "DESCRIBE NETWORK POLICY "*) echo '[{"name":"ALLOWED_IP_LIST","value":"173.245.48.0/20,153.45.19.0/24"}]' ;;
  "SHOW USER PROGRAMMATIC ACCESS TOKENS"*) has pat && echo '[{"name":"AGENTS_POWERBI_INGRESS_PAT"}]' || echo '[]' ;;
  *"ADD PROGRAMMATIC ACCESS TOKEN"*) touch "$st/pat"; echo '[{"token_name":"AGENTS_POWERBI_INGRESS_PAT","token_secret":"tok-PBI-SECRET-9"}]' ;;
  "DROP SERVICE IF EXISTS "*) rm -f "$st/service" ;;
  "DROP EXTERNAL ACCESS INTEGRATION IF EXISTS "*) rm -f "$st/eai" ;;
  "DROP COMPUTE POOL IF EXISTS "*) rm -f "$st/pool" ;;
  "DROP USER IF EXISTS "*) rm -f "$st/user" ;;
  "DROP ROLE IF EXISTS "*) rm -f "$st/role" ;;
  "DROP DATABASE IF EXISTS "*) rm -f "$st/db" ;;
  SHOW*|DESCRIBE*|SELECT*) echo '[]' ;;
esac
exit 0
STUB
cat > "$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '173.245.48.0/20\n103.21.244.0/22\n'
STUB
cat > "$T/bin/npx" <<STUB
#!/usr/bin/env bash
echo "npx \$*" >> "$T/calls.log"
STUB
cat >> "$T/bin/npx" <<'STUB'
case "$*" in
  "wrangler versions list"*|"wrangler deployments list"*) [[ -n "${WORKER_EXISTS:-}" ]] || exit 1 ;;
  "wrangler secret put "*) cat > /dev/null ;;
  "wrangler delete "*) : ;;
  *) exit 1 ;;
esac
STUB
cat > "$T/bin/docker" <<STUB
#!/usr/bin/env bash
echo "docker \$*" >> "$T/calls.log"
[[ "\$1" == push ]] && echo "latest: digest: sha256:2222222222222222222222222222222222222222222222222222222222222222 size: 99"
exit 0
STUB
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH"
S="$T/apps/powerbi/scripts"
reset() { rm -rf "$T/state"; mkdir -p "$T/state"; : > "$T/calls.log"; : > "$T/sql.log"; : > "$T/applied.sql"; }
ENVF="$T/apps/powerbi/.env"
write_env() {
  cat > "$ENVF" <<'ENV'
SNOWFLAKE_ACCOUNT=ORG-PBIACCT
SNOWFLAKE_CONNECTION=pbiconn
SNOWFLAKE_USER=SOMEONE_ELSE
DEFAULT_AGENT_FQN=SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT
POWERBI_AUTH_MODE=entra-sso
POWERBI_EDGE_URL=https://edge.example.com
AZURE_TENANT_ID=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
OBO_CLIENT_ID=obo-id
OBO_CLIENT_SECRET=obo-SECRET-VALUE-7
SNOWFLAKE_SCOPE=api://x/session:role-any
ENTRA_AUDIENCE_URI=api://edge/x
ENTRA_ALLOWED_CLIENT_IDS=a
ENTRA_REQUIRED_SCOPE=x
EDGE_SESSION_SECRET=0123456789012345678901234567890123456789
ENV
  chmod 600 "$ENVF"
}

# --- set-svc-network-policy.sh ---
reset; write_env
out="$(bash "$S/set-svc-network-policy.sh" --nat-cidr 153.45.19.0/24 2>&1)"
check "policy targets AGENTS_POWERBI_SVC, not SNOWFLAKE_USER" "$out" "ALTER USER AGENTS_POWERBI_SVC SET NETWORK_POLICY = AGENTS_POWERBI_INGRESS_POLICY"
check "policy has the Cloudflare and NAT ranges" "$out" "'173.245.48.0/20', '103.21.244.0/22', '153.45.19.0/24'"
check "policy reads the service log" "$(cat "$T/sql.log")" "SHOW SERVICE CONTAINERS IN SERVICE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI"
refute "policy dry run creates nothing" "$(cat "$T/sql.log")" "CREATE NETWORK POLICY"
check "policy uses SNOWFLAKE_CONNECTION" "$(cat "$T/calls.log")" "sql -c pbiconn"
rc=0; out="$(bash "$S/set-svc-network-policy.sh" --user ALICE 2>&1)" || rc=$?
expect_rc "policy refuses a non-Power BI user" 1 "$rc"
bash "$S/set-svc-network-policy.sh" --nat-cidr 153.45.19.0/24 --apply >/dev/null 2>&1
check "policy --apply creates the policy" "$(cat "$T/sql.log")" "CREATE NETWORK POLICY IF NOT EXISTS AGENTS_POWERBI_INGRESS_POLICY"

# --- mint-svc-pat.sh ---
reset; write_env
out="$(bash "$S/mint-svc-pat.sh" 2>&1)"
check "pat plan" "$out" "ALTER USER AGENTS_POWERBI_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_POWERBI_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_POWERBI_USER'"
out="$(bash "$S/mint-svc-pat.sh" --apply 2>&1)"
check "pat writes SPCS_PAT" "$(cat "$ENVF")" "SPCS_PAT=tok-PBI-SECRET-9"
refute "pat never prints the token" "$out" "tok-PBI-SECRET-9"
expect_rc "pat .env mode 600" 600 "$(mode_of "$ENVF")"
rc=0; bash "$S/mint-svc-pat.sh" --apply >/dev/null 2>&1 || rc=$?
expect_rc "pat refuses a second mint without --replace" 1 "$rc"

# --- set-edge-secrets.sh ---
reset; write_env; sed -i.bak '/^EDGE_SESSION_SECRET=/d' "$ENVF"; chmod 644 "$ENVF"
out="$(WORKER_EXISTS=1 bash "$S/set-edge-secrets.sh" 2>&1)"
expect_rc "one EDGE_SESSION_SECRET line" 1 "$(grep -c '^EDGE_SESSION_SECRET=' "$ENVF")"
expect_rc "set-edge-secrets leaves .env mode 600" 600 "$(mode_of "$ENVF")"
es1="$(grep '^EDGE_SESSION_SECRET=' "$ENVF")"
WORKER_EXISTS=1 bash "$S/set-edge-secrets.sh" >/dev/null 2>&1
check "a re-run keeps EDGE_SESSION_SECRET" "$(cat "$ENVF")" "$es1"
printf '%s' "$out" > "$T/out.txt"
leaks "set-edge-secrets prints no secret" "$T/out.txt" "${es1#*=}" obo-SECRET-VALUE-7
rc=0; out="$(bash "$S/set-edge-secrets.sh" 2>&1)" || rc=$?
expect_rc "set-edge-secrets needs --create for a missing Worker" 1 "$rc"

# --- fill-dev-secrets.sh ---
reset; write_env
out="$(bash "$S/fill-dev-secrets.sh" 2>&1)"
check "entra-sso without SNOWFLAKE_PAT skips that secret" "$out" "leaving that secret unchanged"
refute "no SNOWFLAKE_PAT ALTER in entra-sso" "$(cat "$T/applied.sql")" "CONFIG.SNOWFLAKE_PAT"
check "fill applies DEFAULT_AGENT_FQN" "$(cat "$T/applied.sql")" "ALTER SECRET AGENTS_POWERBI_DB.CONFIG.DEFAULT_AGENT_FQN"
check "fill uses SNOWFLAKE_CONNECTION and --silent" "$(cat "$T/calls.log")" "sql -c pbiconn --enable-templating none --silent -f"
sed -i.bak 's/^POWERBI_AUTH_MODE=.*/POWERBI_AUTH_MODE=pat/' "$ENVF"
rc=0; bash "$S/fill-dev-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "pat mode needs SNOWFLAKE_PAT" 1 "$rc"

# --- validate-env.sh ---
reset; write_env
rc=0; out="$(bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate passes without SPCS_BASE (a warning)" 0 "$rc"
check "missing SPCS_BASE is a warning" "$out" "warn  SPCS_BASE is unset"
out="$(VALIDATE_FOR=spcs-create bash "$S/validate-env.sh" 2>&1)"
check "spcs-create explains the missing SPCS_BASE" "$out" "deploy-spcs.sh --create writes it once the service is up"
echo "SPCS_BASE=https://x.example.com/path" >> "$ENVF"
rc=0; bash "$S/validate-env.sh" >/dev/null 2>&1 || rc=$?
expect_rc "validate fails a SPCS_BASE with a path" 1 "$rc"
write_env; touch "$T/state/role" "$T/state/svc_policy"
out="$(bash "$S/validate-env.sh" --live 2>&1)"
check "--live: account" "$out" "snow connection is account PBIACCT"
check "--live: agent" "$out" "AGENTS_POWERBI_USER has USAGE on agent SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT"
check "--live: endpoint role" "$out" "AGENTS_POWERBI_USER holds a service role on AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI"
check "--live: svc policy" "$out" "AGENTS_POWERBI_SVC uses network policy AGENTS_POWERBI_INGRESS_POLICY"
check "--live: no secret grants" "$out" "AGENTS_POWERBI_USER holds no secret grants"

# --- deploy-spcs.sh ---
reset; write_env
rc=0; out="$(READY_TIMEOUT_SECS=5 bash "$S/deploy-spcs.sh" --no-build 2>&1)" || rc=$?
expect_rc "a plain roll refuses a missing service" 1 "$rc"
check "the refusal points at --create" "$out" "First install: deploy-spcs.sh --create"
refute "nothing pushed before the refusal" "$(cat "$T/calls.log")" "docker push"
rc=0; out="$(READY_TIMEOUT_SECS=5 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)" || rc=$?
expect_rc "deploy-spcs --create succeeds" 0 "$rc"
A="$(cat "$T/applied.sql")"
check "--create runs as SYSADMIN" "$A" "USE ROLE SYSADMIN;"
check "--create uses the pool and EAI" "$A" "IN COMPUTE POOL AGENTS_POWERBI_POOL"
check "--create attaches the EAI" "$A" "EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_POWERBI_EAI)"
check "--create renders the account" "$A" "SNOWFLAKE_ACCOUNT: ORG-PBIACCT"
check "--create keeps entra-sso" "$A" "POWERBI_AUTH_MODE: entra-sso"
refute "entra-sso mounts no SNOWFLAKE_PAT" "$A" "CONFIG.SNOWFLAKE_PAT"
check "--create grants the endpoint role" "$A" "GRANT SERVICE ROLE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_POWERBI_USER;"
check "--create writes SPCS_BASE" "$(cat "$ENVF")" "SPCS_BASE=https://pbi123-org-pbiacct.snowflakecomputing.app"
check "--create uses SNOWFLAKE_CONNECTION" "$(cat "$T/calls.log")" "spcs image-registry login -c pbiconn"
rc=0; out="$(READY_TIMEOUT_SECS=5 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)" || rc=$?
expect_rc "--create refuses an existing service" 1 "$rc"
reset; write_env; sed -i.bak 's/^POWERBI_AUTH_MODE=.*/POWERBI_AUTH_MODE=pat/' "$ENVF"
echo "SPCS_BASE=https://old.example.snowflakecomputing.app" >> "$ENVF"
rc=0; out="$(READY_TIMEOUT_SECS=5 bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
A="$(cat "$T/applied.sql")"
check "pat mode mounts the SNOWFLAKE_PAT secret" "$A" "objectName: AGENTS_POWERBI_DB.CONFIG.SNOWFLAKE_PAT"
check "pat mode sets ALLOW_INSECURE_AUTH_MODE" "$A" 'ALLOW_INSECURE_AUTH_MODE: "1"'
expect_rc "--create replaces a stale SPCS_BASE (exit 0)" 0 "$rc"
refute "the stale SPCS_BASE is replaced" "$(cat "$ENVF")" "SPCS_BASE=https://old.example.snowflakecomputing.app"
: > "$T/applied.sql"
rc=0; out="$(READY_TIMEOUT_SECS=5 bash "$S/deploy-spcs.sh" --no-build --update --update-env --skip-validate 2>&1)" || rc=$?
expect_rc "a roll with --update --update-env succeeds" 0 "$rc"
check "--update pins the digest" "$(cat "$T/applied.sql")" "agents-powerbi@sha256:2222222222222222222222222222222222222222222222222222222222222222"
check "--update-env overwrites SPCS_BASE" "$(cat "$ENVF")" "SPCS_BASE=https://pbi123-org-pbiacct.snowflakecomputing.app"

# --- teardown.sh ---
reset; write_env
for o in service eai pool user role db policy; do touch "$T/state/$o"; done
out="$(bash "$S/teardown.sh" 2>&1)"
check "teardown plan lists the service" "$out" "exists   service AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI"
check "teardown plan lists the database" "$out" "exists   database AGENTS_POWERBI_DB"
check "teardown plan keeps the policy by default" "$out" "kept (pass --drop-ingress-policy to drop it)"
check "teardown plan names the grant backup" "$out" "save its grants to apps/powerbi/.teardown/AGENTS_POWERBI_USER.sql"
if grep -qE "^(DROP|ALTER|GRANT|REVOKE)" "$T/sql.log"; then echo "FAIL teardown plan changed state"; FAILS=$((FAILS+1)); else echo "ok   teardown plan is read-only"; fi
rc=0; out="$(bash "$S/teardown.sh" down 2>&1)" || rc=$?
expect_rc "teardown down needs --yes" 1 "$rc"
rc=0; out="$(STUB_ACCOUNT=OTHER bash "$S/teardown.sh" down --yes 2>&1)" || rc=$?
expect_rc "teardown refuses another account" 1 "$rc"
refute "nothing dropped in the wrong account" "$(cat "$T/sql.log")" "DROP "
rc=0; out="$(bash "$S/teardown.sh" plan --verify 2>&1)" || rc=$?
expect_rc "--verify fails while objects exist" 1 "$rc"
mv "$ENVF" "$ENVF.off"
rc=0; out="$(bash "$S/teardown.sh" down --yes 2>&1)" || rc=$?
expect_rc "down without .env refuses" 1 "$rc"
check "down without .env says why" "$out" "down needs SNOWFLAKE_ACCOUNT"
mv "$ENVF.off" "$ENVF"
: > "$T/sql.log"; : > "$T/calls.log"; echo ALICE > "$T/state/attached"
rc=0; out="$(bash "$S/teardown.sh" down --yes --keep-worker --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "a foreign user on the policy fails the run" 1 "$rc"
check "teardown names the foreign user" "$out" "attached to user ALICE, which is not one of ours"
refute "never unsets a foreign user" "$(cat "$T/sql.log")" "ALTER USER ALICE"
check "the rest still ran" "$(cat "$T/sql.log")" "DROP DATABASE IF EXISTS AGENTS_POWERBI_DB"
reset; write_env
for o in service eai pool user role db policy; do touch "$T/state/$o"; done
echo AGENTS_POWERBI_SVC > "$T/state/attached"
rc=0; out="$(WORKER_EXISTS=1 bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown down succeeds" 0 "$rc"
L="$(cat "$T/sql.log")"
check "drops the service as SYSADMIN" "$(cat "$T/calls.log")" "--role SYSADMIN"
check "unsets the policy from the svc user" "$L" "ALTER USER AGENTS_POWERBI_SVC UNSET NETWORK_POLICY"
check "drops the policy" "$L" "DROP NETWORK POLICY IF EXISTS AGENTS_POWERBI_INGRESS_POLICY"
check "stops the pool first" "$L" "ALTER COMPUTE POOL IF EXISTS AGENTS_POWERBI_POOL STOP ALL"
check "drops the user" "$L" "DROP USER IF EXISTS AGENTS_POWERBI_SVC"
check "drops the role" "$L" "DROP ROLE IF EXISTS AGENTS_POWERBI_USER"
check "deletes the Worker" "$(cat "$T/calls.log")" "npx wrangler delete --name agents-embed-powerbi --force"
if [[ "$(grep -n 'SHOW GRANTS TO ROLE AGENTS_POWERBI_USER' <<<"$L" | head -1 | cut -d: -f1)" -lt "$(grep -n 'DROP ROLE IF EXISTS' <<<"$L" | head -1 | cut -d: -f1)" ]]; then
  echo "ok   grants are saved before the role is dropped"; else echo "FAIL grants saved after the DROP ROLE"; FAILS=$((FAILS+1)); fi
G="$T/apps/powerbi/.teardown/AGENTS_POWERBI_USER.sql"
check "backup has the agent grant" "$(cat "$G")" "GRANT USAGE ON AGENT SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT TO ROLE AGENTS_POWERBI_USER;"
check "backup has the grantee" "$(cat "$G")" "GRANT ROLE AGENTS_POWERBI_USER TO USER ALICE_PBI_VIEWER;"
refute "backup skips the host database" "$(cat "$G")" "ON SCHEMA AGENTS_POWERBI_DB"
check "backup keeps the endpoint service role" "$(cat "$G")" "GRANT SERVICE ROLE AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_POWERBI_USER;"
expect_rc "backup mode 600" 600 "$(mode_of "$G")"
rc=0; out="$(bash "$S/teardown.sh" plan --verify --keep-worker --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "--verify passes after down" 0 "$rc"
: > "$T/calls.log"
bash "$S/teardown.sh" down --yes --keep-worker >/dev/null 2>&1 || true
refute "--keep-worker leaves the Worker" "$(cat "$T/calls.log")" "wrangler delete"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
