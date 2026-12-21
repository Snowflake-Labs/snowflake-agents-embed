#!/usr/bin/env bash
# Offline checks: SQL/spec strings plus real script execution against snow/curl/wrangler stubs.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/tableau/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
expect_rc() { # name want got
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi
}

boot="$(cat "$S/bootstrap-dev-spcs.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_TABLEAU_APP_DB.PUBLIC.IMAGE_REPO"
svc="$(cat "$S/create-dev-service.sql")"
check "create-dev-service is SYSADMIN" "$svc" "USE ROLE SYSADMIN"
check "create-dev-service image" "$svc" "/agents_tableau_app_db/public/image_repo/agents-tableau-app:latest"
check "service_spec image repo" "$(cat "$ROOT/apps/tableau/service_spec.yml")" "/public/image_repo/agents-tableau-app"
check "ALLOWED_ORIGIN env name" "$svc" "envVarName: ALLOWED_ORIGIN"
for f in validate-env deploy-edge set-edge-secrets smoke-test rotate-secret fill-dev-secrets deploy-spcs push-dev-image set-svc-network-policy e2e-stack; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
done
bash -n "$S/publish-e2e.sh" && echo "ok   syntax publish-e2e.sh" || { echo "FAIL syntax publish-e2e.sh"; FAILS=$((FAILS+1)); }
retarget="$(python3 - "$S/publish-workbook.py" <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location("pw", sys.argv[1]); pw = importlib.util.module_from_spec(spec); spec.loader.exec_module(pw)
twb = ("<zone extension-url='https://old.example.dev/index.html' />"
       "<zone param='[com.snowflake.agents.tableau].[0.1.0].[https://old.example.dev/index.html]' />"
       "<source-location><url>https://old.example.dev/index.html</url></source-location>")
out, old = pw.retarget_edge(twb, "https://new.example.dev")
print("retarget", old, out.count("https://new.example.dev/index.html"), "old.example" in out)
PY
)"
check "publish-workbook retargets every extension URL" "$retarget" "retarget ['https://old.example.dev'] 3 False"
siteext="$(python3 - "$S/site-extensions.py" <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location("se", sys.argv[1]); se = importlib.util.module_from_spec(spec); spec.loader.exec_module(se)
out = [se.entry_url("https://edge.example.dev/")]
for bad in ("http://edge.example.dev", "https://x.pages.dev", "https://edge.example.dev/path"):
    try:
        se.entry_url(bad); out.append("accepted " + bad)
    except SystemExit:
        out.append("rejected")
print("siteext", out)
PY
)"
check "site-extensions entry URL validation" "$siteext" "siteext ['https://edge.example.dev/index.html', 'rejected', 'rejected', 'rejected']"
rc=0; python3 "$S/site-extensions.py" apply >/dev/null 2>&1 || rc=$?
expect_rc "site-extensions apply refuses without --yes" 1 "$rc"
bash -n "$ROOT/apps/tableau/e2e/run-e2e.sh" && echo "ok   syntax run-e2e.sh" || { echo "FAIL syntax run-e2e.sh"; FAILS=$((FAILS+1)); }
check "deploy-edge passes VITE_TABLEAU_AUTH_MODE" "$(cat "$S/deploy-edge.sh")" 'VITE_TABLEAU_AUTH_MODE="$AUTH_MODE"'
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name "$WORKER"'
check "set-edge-secrets wrangler --name" "$(cat "$S/set-edge-secrets.sh")" 'wrangler secret put "$key" --name "$WORKER"'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
check "push-dev-image honours IMAGE_TAG" "$(cat "$S/push-dev-image.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
check "fill-dev-secrets honours SECRET_SCHEMA" "$(cat "$S/fill-dev-secrets.sh")" 'SECRET_SCHEMA:-CONFIG'

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
for tool in snow curl wrangler; do
  printf '#!/usr/bin/env bash\necho "[stub %s] $*" >> "%s/calls.log"\nexit 0\n' "$tool" "$TMP" > "$TMP/bin/$tool"
  chmod +x "$TMP/bin/$tool"
done
mkenv() { # file extra-lines... (extra keys win; written first)
  local f="$1"; shift
  { printf '%s\n' "$@"
    echo "SNOWFLAKE_ACCOUNT=org-acct"; echo "TABLEAU_AUTH_MODE=snowflake-oauth"; echo "NETWORK_MODE=$NM"
    echo "SPCS_BASE=https://svc.example"; echo "SPCS_PAT=pat-value"; echo "ALLOWED_ORIGIN=https://tab.example"
    echo "OAUTH_CLIENT_ID=id"; echo "OAUTH_REDIRECT_URI=https://tab.example/oauth/callback"; echo "OAUTH_CLIENT_PRIVATE_KEY=key"; } > "$f"; chmod 600 "$f"
}

NM=public; mkenv "$TMP/ok.env"
rc=0; ENV_FILE="$TMP/ok.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env accepts a valid public env" 0 "$rc"

NM=privatelink; mkenv "$TMP/ph.env" "SPCS_VPC_SERVICE_ID=REPLACE_WITH_VPC_SERVICE_ID"
rc=0; ENV_FILE="$TMP/ph.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env rejects placeholder VPC id" 1 "$rc"

NM=public; mkenv "$TMP/bad.env" "ALLOWED_ORIGIN=http://insecure.example/path"
rc=0; ENV_FILE="$TMP/bad.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env rejects non-https origin" 1 "$rc"

NM=public; mkenv "$TMP/sec.env" "OAUTH_CLIENT_SECRET=secret-value"; grep -v '^OAUTH_CLIENT_PRIVATE_KEY=' "$TMP/sec.env" > "$TMP/sec2.env"; chmod 600 "$TMP/sec2.env"
rc=0; ENV_FILE="$TMP/sec2.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env accepts OAUTH_CLIENT_SECRET without a private key" 0 "$rc"

NM=public; grep -v '^OAUTH_CLIENT_PRIVATE_KEY=' "$TMP/ok.env" > "$TMP/nokey.env"; chmod 600 "$TMP/nokey.env"
rc=0; ENV_FILE="$TMP/nokey.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env rejects snowflake-oauth with neither secret nor key" 1 "$rc"
grep -v '^OAUTH_CLIENT_ID=' "$TMP/nokey.env" > "$TMP/noclient.env"; chmod 600 "$TMP/noclient.env"
rc=0; VALIDATE_FOR=e2e-stack ENV_FILE="$TMP/noclient.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env VALIDATE_FOR=e2e-stack defers the OAuth client id and key" 0 "$rc"
grep -q "e2e-stack.sh creates the run's integration" "$TMP/out" && echo "ok     warns that the stack fills OAUTH_CLIENT_ID" || { echo "FAIL no OAUTH_CLIENT_ID warning"; FAILS=$((FAILS+1)); }
rc=0; ENV_FILE="$TMP/noclient.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env without VALIDATE_FOR still needs OAUTH_CLIENT_ID" 1 "$rc"

NM=public; mkenv "$TMP/pat24.env" "TABLEAU_AUTH_MODE=pat" "TABLEAU_SHARED_SECRET=short-secret-24-chars!" "SNOWFLAKE_PAT=pat-value"
rc=0; ENV_FILE="$TMP/pat24.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env rejects a 24-char shared secret" 1 "$rc"

NM=public; mkenv "$TMP/pat32.env" "TABLEAU_AUTH_MODE=pat" "TABLEAU_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345" "SNOWFLAKE_PAT=pat-value"
rc=0; ENV_FILE="$TMP/pat32.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env accepts a 32-char shared secret in pat mode" 0 "$rc"

NM=public; mkenv "$TMP/kp.env" "TABLEAU_AUTH_MODE=keypair-service" "TABLEAU_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345" "SNOWFLAKE_USER=svc" "SNOWFLAKE_PRIVATE_KEY=pem"
rc=0; ENV_FILE="$TMP/kp.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env rejects keypair-service without TABLEAU_ALLOW_KEYPAIR" 1 "$rc"

NM=public; mkenv "$TMP/kpok.env" "TABLEAU_AUTH_MODE=keypair-service" "TABLEAU_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345" "SNOWFLAKE_USER=svc" "SNOWFLAKE_PRIVATE_KEY=pem" "TABLEAU_ALLOW_KEYPAIR=1"
rc=0; ENV_FILE="$TMP/kpok.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env accepts keypair-service with TABLEAU_ALLOW_KEYPAIR" 0 "$rc"

NM=public; mkenv "$TMP/ext.env" "TABLEAU_AUTH_MODE=external-oauth" "EXTERNAL_OAUTH_ISSUER=https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111/v2.0" "EXTERNAL_OAUTH_CLIENT_ID=cid" "EXTERNAL_OAUTH_AUDIENCE=api://sf"
rc=0; ENV_FILE="$TMP/ext.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env accepts external-oauth issuers" 0 "$rc"

mkdir -p "$TMP/outsql"
NM=public; mkenv "$TMP/oauthfill.env" "DEFAULT_AGENT_FQN=DB.SCH.AGENT" "TAB_BASE_HOST=tab.example" "TABLEAU_EDGE_URL=https://edge.example"
# no SNOWFLAKE_PAT
grep -v '^SPCS_PAT=' "$TMP/oauthfill.env" | grep -v '^SNOWFLAKE_PAT=' > "$TMP/oauthfill2.env" || true
{ cat "$TMP/oauthfill.env"; echo "DEFAULT_AGENT_FQN=DB.SCH.AGENT"; echo "TAB_BASE_HOST=tab.example"; } > "$TMP/oauthfill3.env"
chmod 600 "$TMP/oauthfill3.env"
rc=0; ENV_FILE="$TMP/oauthfill3.env" PATH="$TMP/bin:$PATH" bash "$S/fill-dev-secrets.sh" --output "$TMP/outsql/fill.sql" >"$TMP/out" 2>&1 || rc=$?
expect_rc "fill-dev-secrets snowflake-oauth without a PAT" 0 "$rc"
check "fill SQL includes OAUTH_CLIENT_ID" "$(cat "$TMP/outsql/fill.sql")" "OAUTH_CLIENT_ID"
check "fill SQL includes schema CONFIG" "$(cat "$TMP/outsql/fill.sql")" "AGENTS_TABLEAU_APP_DB.CONFIG"

rc=0; ENV_FILE="$TMP/oauthfill3.env" SECRET_SCHEMA=CONFIG_SFOAUTH PATH="$TMP/bin:$PATH" bash "$S/fill-dev-secrets.sh" --output "$TMP/outsql/fill2.sql" >"$TMP/out" 2>&1 || rc=$?
expect_rc "fill-dev-secrets honours SECRET_SCHEMA" 0 "$rc"
check "fill SQL uses CONFIG_SFOAUTH" "$(cat "$TMP/outsql/fill2.sql")" "AGENTS_TABLEAU_APP_DB.CONFIG_SFOAUTH"

rc=0; PATH="$TMP/bin:$PATH" bash "$S/e2e-stack.sh" snowflake-oauth plan >"$TMP/plan.out" 2>&1 || rc=$?
expect_rc "e2e-stack.sh snowflake-oauth plan is offline" 0 "$rc"
check "e2e-stack plan names the sfoauth service" "$(cat "$TMP/plan.out")" "AGENTS_TABLEAU_SFOAUTH"

# teardown.sh: guards and plan, with a snow stub that reports the account name.
bash -n "$S/teardown.sh" && echo "ok   syntax teardown.sh" || { echo "FAIL syntax teardown.sh"; FAILS=$((FAILS+1)); }
mkdir -p "$TMP/tdbin"
for tool in curl wrangler npx; do cp "$TMP/bin/$tool" "$TMP/tdbin/$tool" 2>/dev/null || { printf '#!/usr/bin/env bash\nexit 1\n' > "$TMP/tdbin/$tool"; chmod +x "$TMP/tdbin/$tool"; }; done
cat > "$TMP/tdbin/snow" <<STUB
#!/usr/bin/env bash
echo "[stub snow] \$*" >> "$TMP/td.log"
echo "[{\"A\":\"\${STUB_ACCOUNT:-ACCT}\"}]"
STUB
chmod +x "$TMP/tdbin/snow"
NM=public; mkenv "$TMP/td.env"
td() { ENV_FILE="$TMP/td.env" PATH="$TMP/tdbin:$PATH" bash "$S/teardown.sh" "$@"; }
rc=0; td keypair-service plan --run t1 >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown plan --run is read-only and succeeds" 0 "$rc"
check "teardown plan lists the run service" "$(cat "$TMP/td.out")" "AGENTS_TABLEAU_KEYPAIR_E2E_T1"
check "teardown plan lists the run schema" "$(cat "$TMP/td.out")" "CONFIG_KEYPAIR_E2E_T1"
check "teardown plan marks missing objects" "$(cat "$TMP/td.out")" "missing"
! grep -Eqi 'DROP ' "$TMP/td.log" && echo "ok   teardown plan runs no DROP" || { echo "FAIL teardown plan ran a DROP"; FAILS=$((FAILS+1)); }
rc=0; td keypair-service down --run t1 >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown down refuses without --yes" 1 "$rc"
rc=0; td keypair-service plan --run "Bad_ID" >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown refuses a malformed run id" 1 "$rc"
rc=0; STUB_ACCOUNT=OTHER td keypair-service down --run t1 --yes >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown refuses an account mismatch" 1 "$rc"
check "teardown mismatch message" "$(cat "$TMP/td.out")" "refusing to change anything"
rc=0; td keypair-service plan --verify --run t1 >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown --verify passes when everything is missing" 0 "$rc"
rc=0; td snowflake-oauth plan >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown plan works for the long-lived stack" 0 "$rc"

cyc="$ROOT/apps/tableau/e2e/run-cycle.sh"
check "run-cycle dry-run lists the teardown" "$(bash "$cyc" keypair-service --run t1 --dry-run 2>&1)" "teardown.sh keypair-service plan --run t1 --verify"
rc=0; bash "$cyc" keypair-service --run t1 >"$TMP/cy.out" 2>&1 || rc=$?
expect_rc "run-cycle refuses without --yes" 1 "$rc"
rc=0; bash "$cyc" keypair-service --run BAD --dry-run >"$TMP/cy.out" 2>&1 || rc=$?
expect_rc "run-cycle refuses a bad run id" 1 "$rc"

# --- hardening: shared libs, --create/--respec, OAuth integration, PAT and policy wrappers, teardown ---
# One stateful snow stub: answers from $TMP/st, logs every call to l.calls and every statement (-q and -f bodies) to l.sql.
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
leaks() { # name secret files...
  local n="$1" sec="$2"; shift 2
  if cat "$@" 2>/dev/null | grep -qF -- "$sec"; then echo "FAIL $n: secret leaked"; FAILS=$((FAILS+1)); else echo "ok   $n"; fi
}
L="$TMP/lbin"; mkdir -p "$L" "$TMP/st"
DIGEST="sha256:$(printf 'a%.0s' $(seq 1 64))"
cat > "$L/snow" <<STUB
#!/usr/bin/env bash
T="$TMP"; HU="TABLEAU"; HL="tableau"
STUB
cat >> "$L/snow" <<'STUB'
q=""; f=""; conn=""; all="$*"
while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; -f) f="$2"; shift 2 ;; -c) conn="$2"; shift 2 ;; *) shift ;; esac; done
echo "conn=${conn:-<default>} $all" >> "$T/l.calls"
[[ -z "$q" ]] || echo "$q" >> "$T/l.sql"
[[ -z "$f" ]] || { cat "$f" >> "$T/l.sql"; cp "$f" "$T/st/last.sql"; }
st="$T/st"
case "$q" in
  "SELECT CURRENT_ACCOUNT_NAME()"*) echo '[{"A":"ACCT"}]' ;;
  "SHOW SERVICES LIKE"*) [[ -f "$st/service" ]] && echo "[{\"name\":\"AGENTS_${HU}\"}]" || echo '[]' ;;
  "SHOW SECRETS IN SCHEMA"*) python3 -c 'import json,sys; print(json.dumps([{"name": n} for n in sys.argv[1:]]))' $(cat "$st/secrets") ;;
  "SHOW IMAGE REPOSITORIES"*) echo "[{\"name\":\"IMAGE_REPO\",\"repository_url\":\"org-acct.registry.example/agents_${HL}_app_db/public/image_repo\"}]" ;;
  "DESCRIBE SERVICE"*) python3 -c 'import json,sys; print(json.dumps([{"spec": sys.argv[1]}]))' "$(printf 'spec:\n  containers:\n  - name: app\n    image: "/x/agents-%s-app@sha256:00"\n    env:\n      %s_AUTH_MODE: local-pat\n' "$HL" "$HU")" ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW ENDPOINTS"*) echo '[{"name":"https","ingress_url":"abc-org-acct.snowflakecomputing.app"}]' ;;
  "SELECT SPEC FROM"*) cat "$st/last.sql" 2>/dev/null ;;
  "SHOW NETWORK POLICIES LIKE"*) [[ -f "$st/policy" ]] && echo "[{\"name\":\"AGENTS_${HU}_INGRESS_POLICY\"}]" || echo '[]' ;;
  "SHOW SECURITY INTEGRATIONS LIKE"*) [[ -f "$st/integration" ]] && echo "[{\"name\":\"AGENTS_${HU}_OAUTH\"}]" || echo '[]' ;;
  *SHOW_OAUTH_CLIENT_SECRETS*) echo '[{"C":"{\"OAUTH_CLIENT_ID\":\"cid-123\",\"OAUTH_CLIENT_SECRET\":\"csecret-SECRET-456\"}"}]' ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY'"*) echo '[{"level":"","value":""}]' ;;
  "DESCRIBE NETWORK POLICY"*) echo "does not exist" >&2; exit 1 ;;
  *LOGIN_HISTORY*|"SHOW SERVICE CONTAINERS"*|"SHOW GRANTS"*) echo '[]' ;;
  "SHOW USER PROGRAMMATIC ACCESS TOKENS"*) echo '[]' ;;
  *"ADD PROGRAMMATIC ACCESS TOKEN"*) echo '[{"token_name":"X","token_secret":"tok-SECRET-789"}]' ;;
esac
exit 0
STUB
cat > "$L/docker" <<STUB
#!/usr/bin/env bash
echo "[docker] \$*" >> "$TMP/l.calls"
[[ "\$1" == push ]] && echo "latest: digest: $DIGEST size: 1234"
exit 0
STUB
cat > "$L/npx" <<STUB
#!/usr/bin/env bash
echo "[npx] \$*" >> "$TMP/l.calls"
[[ "\$*" == *"deployments list"* && -f "$TMP/st/worker" ]] && exit 0
[[ "\$*" == *"deployments list"* ]] && exit 1
exit 0
STUB
cat > "$L/curl" <<'STUB'
#!/usr/bin/env bash
[[ "$*" == *cloudflare.com/ips-v4* ]] && { printf '173.245.48.0/20\n103.21.244.0/22\n'; exit 0; }
[[ "$*" == *"%{http_code}"* ]] && { printf '200'; exit 0; }
exit 0
STUB
chmod +x "$L"/*
ALL_SECRETS="TABLEAU_SHARED_SECRET SNOWFLAKE_PAT DEFAULT_AGENT_FQN AGENT_ALLOW_LIST ALLOWED_ORIGINS SNOWFLAKE_ACCOUNT_NAME OAUTH_CLIENT_ID OAUTH_CLIENT_PRIVATE_KEY OAUTH_REDIRECT_URI OAUTH_CLIENT_SECRET SNOWFLAKE_PRIVATE_KEY"
lreset() { rm -rf "$TMP/st"; mkdir -p "$TMP/st"; : > "$TMP/l.calls"; : > "$TMP/l.sql"; echo "$ALL_SECRETS" > "$TMP/st/secrets"; }
run() { PATH="$L:$PATH" "$@"; }
lenv() { # file extra-lines... (extra keys win; written first)
  local f="$1"; shift
  { printf '%s\n' "$@"
    echo "SNOWFLAKE_ACCOUNT=org-acct"; echo "TABLEAU_AUTH_MODE=snowflake-oauth"; echo "NETWORK_MODE=public"
    echo "SPCS_BASE=https://svc.example"; echo "SPCS_PAT=pat-value"; echo "ALLOWED_ORIGIN=https://host.example"
    echo "DEFAULT_AGENT_FQN=DB.SCH.AGENT"; echo "OAUTH_CLIENT_ID=id"; echo "OAUTH_REDIRECT_URI=https://edge.example/oauth/callback"
    echo "OAUTH_CLIENT_SECRET=oauth-secret-value"; echo "OAUTH_ROLE=AGENTS_TABLEAU_USER"
    echo "TABLEAU_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz0123456789"; echo "TAB_BASE_HOST=tab.example"; echo "TABLEAU_EDGE_URL=https://edge.example"; } > "$f"; chmod 600 "$f"
}
SVC_FQN="AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU"

# deploy-spcs.sh --respec: renders the .env mode, never local-pat.
lreset; touch "$TMP/st/service"; lenv "$TMP/rs.env"
rc=0; ENV_FILE="$TMP/rs.env" run bash "$S/deploy-spcs.sh" --respec --no-build >"$TMP/rs.out" 2>&1 || rc=$?
expect_rc "deploy-spcs --respec (snowflake-oauth) succeeds" 0 "$rc"
rsql="$(cat "$TMP/l.sql")"
check "--respec alters the service from the rendered spec" "$rsql" "ALTER SERVICE ${SVC_FQN} FROM SPECIFICATION"
check "--respec renders the .env auth mode" "$rsql" 'TABLEAU_AUTH_MODE: "snowflake-oauth"'
check "--respec mounts the OAuth client id" "$rsql" "envVarName: OAUTH_CLIENT_ID"
check "--respec mounts the client secret (set in .env)" "$rsql" "envVarName: OAUTH_CLIENT_SECRET"
check "--respec mounts the redirect URI" "$rsql" "envVarName: OAUTH_REDIRECT_URI"
check "--respec pins the session role" "$rsql" 'OAUTH_ROLE: "AGENTS_TABLEAU_USER"'
check "--respec pins the pushed digest" "$rsql" "agents-tableau-app@${DIGEST}"
refute "--respec never renders local-pat" "$rsql" "local-pat"
refute "--respec drops ALLOW_INSECURE_AUTH_MODE" "$rsql" "ALLOW_INSECURE_AUTH_MODE"
refute "--respec does not mount the PAT in an OAuth mode" "$rsql" "envVarName: SNOWFLAKE_PAT"
refute "--respec leaves no placeholder" "$rsql" "<env:"
check "--respec sets the CORS origin from TAB_BASE_HOST" "$rsql" 'Access-Control-Allow-Origin: ["https://tab.example"]'
check "--respec skips the smoke test while the Worker is missing" "$(cat "$TMP/rs.out")" "smoke test skipped: Worker"
check "deploy-spcs uses SNOWFLAKE_CONNECTION-aware snow_sql" "$(cat "$S/deploy-spcs.sh")" 'scripts/lib/snow.sh'
check "deploy-spcs exports CONN to the smoke test" "$(cat "$S/deploy-spcs.sh")" "export CONN"

lreset; touch "$TMP/st/service"; lenv "$TMP/lp.env" "TABLEAU_AUTH_MODE=local-pat" "ALLOW_INSECURE_AUTH_MODE=1" "SNOWFLAKE_PAT=pat-value"
rc=0; ENV_FILE="$TMP/lp.env" run bash "$S/deploy-spcs.sh" --respec --no-build --skip-validate >"$TMP/lp.out" 2>&1 || rc=$?
expect_rc "--respec refuses local-pat" 1 "$rc"
check "--respec says local-pat is never rendered" "$(cat "$TMP/lp.out")" "never rendered"
refute "--respec refuses before any docker call" "$(cat "$TMP/l.calls")" "[docker]"

lreset; touch "$TMP/st/service"; echo "DEFAULT_AGENT_FQN AGENT_ALLOW_LIST ALLOWED_ORIGINS SNOWFLAKE_ACCOUNT_NAME OAUTH_CLIENT_ID OAUTH_REDIRECT_URI" > "$TMP/st/secrets"
rc=0; ENV_FILE="$TMP/rs.env" run bash "$S/deploy-spcs.sh" --respec --no-build >"$TMP/ms.out" 2>&1 || rc=$?
expect_rc "--respec refuses when a mounted secret is missing" 1 "$rc"
check "--respec names the missing secret" "$(cat "$TMP/ms.out")" "OAUTH_CLIENT_SECRET (run fill-dev-secrets.sh)"
refute "missing secret is caught before the build" "$(cat "$TMP/l.calls")" "[docker]"

lreset; touch "$TMP/st/service"
lenv "$TMP/kp2.env" "TABLEAU_AUTH_MODE=keypair-service" "TABLEAU_ALLOW_KEYPAIR=1" "SNOWFLAKE_USER=AGENTS_TABLEAU_SVC" "SNOWFLAKE_PRIVATE_KEY=pem"
rc=0; ENV_FILE="$TMP/kp2.env" run bash "$S/deploy-spcs.sh" --respec --no-build >"$TMP/kp2.out" 2>&1 || rc=$?
expect_rc "--respec (keypair-service) succeeds" 0 "$rc"
check "keypair spec opts in" "$(cat "$TMP/l.sql")" 'TABLEAU_ALLOW_KEYPAIR: "1"'
check "keypair spec mounts the private key" "$(cat "$TMP/l.sql")" "envVarName: SNOWFLAKE_PRIVATE_KEY"
check "keypair spec mounts the shared secret" "$(cat "$TMP/l.sql")" "envVarName: TABLEAU_SHARED_SECRET"
check "keypair spec names the service user" "$(cat "$TMP/l.sql")" 'SNOWFLAKE_USER: "AGENTS_TABLEAU_SVC"'
refute "keypair spec has no OAuth client" "$(cat "$TMP/l.sql")" "envVarName: OAUTH_CLIENT_ID"

lreset; touch "$TMP/st/service"
rc=0; ENV_FILE="$TMP/rs.env" run bash "$S/deploy-spcs.sh" --no-build >"$TMP/roll.out" 2>&1 || rc=$?
expect_rc "plain roll succeeds" 0 "$rc"
check "plain roll warns that the live service still runs local-pat" "$(cat "$TMP/roll.out")" "Run deploy-spcs.sh --respec"
lreset
rc=0; ENV_FILE="$TMP/rs.env" run bash "$S/deploy-spcs.sh" --no-build >"$TMP/roll.out" 2>&1 || rc=$?
expect_rc "plain roll refuses a missing service" 1 "$rc"
check "missing service points at --create" "$(cat "$TMP/roll.out")" "deploy-spcs.sh --create"

# deploy-spcs.sh --create: SPCS_BASE written when empty, refused when different.
lreset; lenv "$TMP/cr.env"; grep -v '^SPCS_BASE=' "$TMP/cr.env" > "$TMP/cr2.env"; chmod 600 "$TMP/cr2.env"
rc=0; ENV_FILE="$TMP/cr2.env" run bash "$S/deploy-spcs.sh" --create --no-build >"$TMP/cr.out" 2>&1 || rc=$?
expect_rc "deploy-spcs --create succeeds without SPCS_BASE" 0 "$rc"
check "--create validates with a SPCS_BASE warning" "$(cat "$TMP/cr.out")" "warn  SPCS_BASE is unset"
check "--create runs CREATE SERVICE as SYSADMIN" "$(cat "$TMP/l.sql")" "CREATE SERVICE ${SVC_FQN}"
check "--create renders snowflake-oauth" "$(cat "$TMP/l.sql")" 'TABLEAU_AUTH_MODE: "snowflake-oauth"'
check "--create grants the endpoint role" "$(cat "$TMP/l.sql")" "GRANT SERVICE ROLE ${SVC_FQN}!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_TABLEAU_USER"
check "--create saves SPCS_BASE" "$(cat "$TMP/cr2.env")" "SPCS_BASE=https://abc-org-acct.snowflakecomputing.app"
expect_rc "--create keeps .env at 0600" 600 "$(stat -f '%Lp' "$TMP/cr2.env" 2>/dev/null || stat -c '%a' "$TMP/cr2.env")"
lreset
rc=0; ENV_FILE="$TMP/cr.env" run bash "$S/deploy-spcs.sh" --create --no-build >"$TMP/cr.out" 2>&1 || rc=$?
expect_rc "--create replaces a stale SPCS_BASE (exit 0)" 0 "$rc"
refute "the stale SPCS_BASE is replaced" "$(cat "$TMP/cr.env")" "SPCS_BASE=https://svc.example"
lreset
rc=0; ENV_FILE="$TMP/cr.env" run bash "$S/deploy-spcs.sh" --create --update-env --no-build >"$TMP/cr.out" 2>&1 || rc=$?
expect_rc "--create --update-env replaces SPCS_BASE" 0 "$rc"
check "--update-env wrote the new ingress" "$(cat "$TMP/cr.env")" "SPCS_BASE=https://abc-org-acct.snowflakecomputing.app"
lreset; touch "$TMP/st/service"
rc=0; ENV_FILE="$TMP/cr.env" run bash "$S/deploy-spcs.sh" --create --no-build >"$TMP/cr.out" 2>&1 || rc=$?
expect_rc "--create refuses an existing service" 1 "$rc"
rc=0; ENV_FILE="$TMP/cr.env" run bash "$S/deploy-spcs.sh" --create --respec >"$TMP/cr.out" 2>&1 || rc=$?
expect_rc "--create and --respec are exclusive" 1 "$rc"
rc=0; ENV_FILE="$TMP/cr2.env" run bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env (no VALIDATE_FOR) still needs SPCS_BASE" 0 "$rc"
grep -v '^SPCS_BASE=' "$TMP/cr2.env" > "$TMP/nb.env"; chmod 600 "$TMP/nb.env"
rc=0; ENV_FILE="$TMP/nb.env" run bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env fails without SPCS_BASE outside spcs-create" 1 "$rc"
rc=0; VALIDATE_FOR=spcs-create ENV_FILE="$TMP/nb.env" run bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env VALIDATE_FOR=spcs-create warns only" 0 "$rc"

# validate-env --live: the shared live checks.
lreset
rc=0; ENV_FILE="$TMP/rs.env" run bash "$S/validate-env.sh" --live >"$TMP/live.out" 2>&1 || rc=$?
check "validate-env --live checks secret grants on the end-user role" "$(cat "$TMP/live.out")" "AGENTS_TABLEAU_USER holds no secret grants"
check "validate-env --live checks the agent grant" "$(cat "$TMP/live.out")" "no USAGE on agent DB.SCH.AGENT"
check "validate-env --live checks the service user's policy" "$(cat "$TMP/live.out")" "AGENTS_TABLEAU_SVC has no user-level network policy"
expect_rc "validate-env --live fails on the missing grants" 1 "$rc"

# mint-svc-pat.sh: wrapper over scripts/lib/pat.sh.
mp="$(cat "$S/mint-svc-pat.sh")"
check "mint-svc-pat sources scripts/lib/pat.sh" "$mp" 'scripts/lib/pat.sh'
check "mint-svc-pat restricts the PAT to the end-user role" "$mp" 'ROLE="AGENTS_TABLEAU_USER"'
lreset; lenv "$TMP/pat.env"; grep -v '^SPCS_PAT=' "$TMP/pat.env" > "$TMP/pat2.env"; chmod 600 "$TMP/pat2.env"
rc=0; ENV_FILE="$TMP/pat2.env" run bash "$S/mint-svc-pat.sh" >"$TMP/pat.out" 2>&1 || rc=$?
expect_rc "mint-svc-pat plan exits 0" 0 "$rc"
check "mint-svc-pat plan mints AGENTS_TABLEAU_INGRESS_PAT for the service user" "$(cat "$TMP/pat.out")" "ALTER USER AGENTS_TABLEAU_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_TABLEAU_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_TABLEAU_USER'"
rc=0; ENV_FILE="$TMP/pat.env" run bash "$S/mint-svc-pat.sh" >"$TMP/pat.out" 2>&1 || rc=$?
expect_rc "mint-svc-pat refuses an existing SPCS_PAT" 1 "$rc"
lenv "$TMP/patm.env" "TABLEAU_AUTH_MODE=pat"; grep -v '^SPCS_PAT=' "$TMP/patm.env" > "$TMP/patm2.env"; chmod 600 "$TMP/patm2.env"
rc=0; ENV_FILE="$TMP/patm2.env" run bash "$S/mint-svc-pat.sh" --apply >"$TMP/pat.out" 2>&1 || rc=$?
expect_rc "mint-svc-pat --apply succeeds" 0 "$rc"
check "mint-svc-pat saves SPCS_PAT" "$(cat "$TMP/patm2.env")" "SPCS_PAT=tok-SECRET-789"
check "pat mode also saves SNOWFLAKE_PAT" "$(cat "$TMP/patm2.env")" "SNOWFLAKE_PAT=tok-SECRET-789"
leaks "mint-svc-pat never prints the token" "tok-SECRET-789" "$TMP/pat.out" "$TMP/l.calls"

# set-svc-network-policy.sh: wrapper; the default user is the service user, never SNOWFLAKE_USER.
sp="$(cat "$S/set-svc-network-policy.sh")"
check "set-svc-network-policy sources scripts/lib/svc-policy.sh" "$sp" 'scripts/lib/svc-policy.sh'
lreset; lenv "$TMP/np.env" "SNOWFLAKE_USER=AGENTS_TEAMS_SVC"
rc=0; ENV_FILE="$TMP/np.env" run bash "$S/set-svc-network-policy.sh" --nat-cidr 153.45.19.0/24 >"$TMP/np.out" 2>&1 || rc=$?
expect_rc "set-svc-network-policy dry run exits 0" 0 "$rc"
check "the policy targets the service user, not SNOWFLAKE_USER" "$(cat "$TMP/np.out")" "ALTER USER AGENTS_TABLEAU_SVC SET NETWORK_POLICY = AGENTS_TABLEAU_INGRESS_POLICY"
check "the NAT CIDR is merged" "$(cat "$TMP/np.out")" "'153.45.19.0/24'"
refute "the dry run creates nothing" "$(cat "$TMP/l.sql")" "CREATE NETWORK POLICY"
rc=0; ENV_FILE="$TMP/np.env" run bash "$S/set-svc-network-policy.sh" --user AGENTS_TEAMS_SVC >"$TMP/np.out" 2>&1 || rc=$?
expect_rc "set-svc-network-policy refuses another host's user" 1 "$rc"

# create-oauth-integration.sh
oenv() { lenv "$1" "$@"; grep -vE '^(OAUTH_REDIRECT_URI|OAUTH_ROLE|OAUTH_CLIENT_SECRET|OAUTH_CLIENT_ID)=' "$1" > "$1.t"; mv "$1.t" "$1"; chmod 600 "$1"; }
lreset; oenv "$TMP/oi.env" "TABLEAU_EDGE_URL=https://edge.example"
rc=0; ENV_FILE="$TMP/oi.env" run bash "$S/create-oauth-integration.sh" >"$TMP/oi.out" 2>&1 || rc=$?
expect_rc "create-oauth-integration plan exits 0" 0 "$rc"
oi="$(cat "$TMP/oi.out")"
check "integration name" "$oi" "CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_TABLEAU_OAUTH"
check "redirect URI from the edge URL" "$oi" "OAUTH_REDIRECT_URI = 'https://edge.example/oauth/callback'"
check "role scope pre-authorizes the end-user role" "$oi" "PRE_AUTHORIZED_ROLES_LIST = ('AGENTS_TABLEAU_USER')"
check "any-role mode is off with a fixed role" "$oi" "OAUTH_ANY_ROLE_MODE = 'DISABLE'"
check "privileged roles are blocked" "$oi" "BLOCKED_ROLES_LIST = ('ACCOUNTADMIN', 'ORGADMIN', 'SECURITYADMIN')"
check "the integration carries the ingress policy" "$oi" "NETWORK_POLICY = AGENTS_TABLEAU_INGRESS_POLICY"
check "plan names the keys it will save" "$oi" "then save OAUTH_CLIENT_ID and OAUTH_CLIENT_SECRET"
expect_rc "plan runs no SQL" 0 "$(grep -c 'SECURITY INTEGRATION' "$TMP/l.sql" || true)"
rc=0; ENV_FILE="$TMP/oi.env" run bash "$S/create-oauth-integration.sh" --any-role >"$TMP/oi.out" 2>&1 || rc=$?
check "--any-role enables any-role mode" "$(cat "$TMP/oi.out")" "OAUTH_ANY_ROLE_MODE = 'ENABLE'"
refute "--any-role pre-authorizes no role" "$(cat "$TMP/oi.out")" "PRE_AUTHORIZED_ROLES_LIST"
lreset; touch "$TMP/st/integration" "$TMP/st/policy"
rc=0; ENV_FILE="$TMP/oi.env" run bash "$S/create-oauth-integration.sh" --apply >"$TMP/oi.out" 2>&1 || rc=$?
expect_rc "--apply refuses an existing integration" 1 "$rc"
check "the refusal points at --replace" "$(cat "$TMP/oi.out")" "pass --replace"
refute "nothing created over an existing integration" "$(cat "$TMP/l.sql")" "CREATE SECURITY INTEGRATION"
lreset
rc=0; ENV_FILE="$TMP/oi.env" run bash "$S/create-oauth-integration.sh" --apply >"$TMP/oi.out" 2>&1 || rc=$?
expect_rc "--apply refuses a missing network policy" 1 "$rc"
lreset; touch "$TMP/st/policy"
rc=0; ENV_FILE="$TMP/oi.env" run bash "$S/create-oauth-integration.sh" --apply >"$TMP/oi.out" 2>&1 || rc=$?
expect_rc "--apply creates the integration" 0 "$rc"
check "--apply ran the CREATE" "$(cat "$TMP/l.sql")" "CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_TABLEAU_OAUTH"
check "--apply saves OAUTH_CLIENT_ID" "$(cat "$TMP/oi.env")" "OAUTH_CLIENT_ID=cid-123"
check "--apply saves OAUTH_CLIENT_SECRET" "$(cat "$TMP/oi.env")" "OAUTH_CLIENT_SECRET=csecret-SECRET-456"
check "--apply saves the redirect URI" "$(cat "$TMP/oi.env")" "OAUTH_REDIRECT_URI=https://edge.example/oauth/callback"
check "--apply saves the role" "$(cat "$TMP/oi.env")" "OAUTH_ROLE=AGENTS_TABLEAU_USER"
expect_rc "--apply keeps .env at 0600" 600 "$(stat -f '%Lp' "$TMP/oi.env" 2>/dev/null || stat -c '%a' "$TMP/oi.env")"
leaks "create-oauth-integration never prints the client secret" "csecret-SECRET-456" "$TMP/oi.out" "$TMP/l.calls"
lreset; touch "$TMP/st/integration" "$TMP/st/policy"
rc=0; ENV_FILE="$TMP/oi.env" run bash "$S/create-oauth-integration.sh" --apply --replace >"$TMP/oi.out" 2>&1 || rc=$?
expect_rc "--replace re-creates the integration" 0 "$rc"
check "--replace uses CREATE OR REPLACE" "$(cat "$TMP/l.sql")" "CREATE OR REPLACE SECURITY INTEGRATION AGENTS_TABLEAU_OAUTH"

# run-e2e.sh cloud: a failed setup (Tableau Cloud sign-in) stops the run, so one bad password is one attempt, not six.
mkdir -p "$TMP/e2ebin"
cat > "$TMP/e2ebin/npx" <<STUB
#!/usr/bin/env bash
echo "\$*" >> "$TMP/e2e-npx.log"
[[ " \$* " == *" --project=setup "* ]] && exit 1
exit 0
STUB
chmod +x "$TMP/e2ebin/npx"; : > "$TMP/e2e-npx.log"
rc=0; out="$(E2E_RESULTS_DIR="$TMP/e2e-results" PATH="$TMP/e2ebin:$PATH" bash "$ROOT/apps/tableau/e2e/run-e2e.sh" cloud snowflake-oauth 2>&1)" || rc=$?
expect_rc "run-e2e cloud fails when setup fails" 1 "$rc"
expect_rc "  Playwright ran once (setup only)" 1 "$(grep -c 'playwright test' "$TMP/e2e-npx.log")"
check "  later projects are skipped with the reason" "$out" "skipped: setup (Tableau Cloud sign-in) failed earlier in this run"

# sync-env.sh: env_set, and the root SNOWFLAKE_USER of another host never becomes the service user.
se="$(cat "$S/sync-env.sh")"
check "sync-env writes with env_set" "$se" 'env_set "$file" "$dest"'
refute "sync-env has no private set_key" "$se" "set_key()"
mkdir -p "$TMP/sync"; printf 'SNOWFLAKE_ACCOUNT=org-acct\nSNOWFLAKE_USER=AGENTS_TEAMS_SVC\nTABLEAU_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz0123456789\n' > "$TMP/root.env"
rc=0; ROOT_ENV="$TMP/root.env" SYNC_APP_DIR="$TMP/sync" bash "$S/sync-env.sh" >"$TMP/sync.out" 2>&1 || rc=$?
check "sync-env maps SNOWFLAKE_USER to the service user" "$(cat "$TMP/sync/.env")" "SNOWFLAKE_USER=AGENTS_TABLEAU_SVC"
refute "sync-env never copies another host's user" "$(cat "$TMP/sync/.env")" "AGENTS_TEAMS_SVC"
printf 'SNOWFLAKE_USER=AGENTS_TABLEAU_KP\n' >> "$TMP/root.env"; sed -i.bak '/AGENTS_TEAMS_SVC/d' "$TMP/root.env"
rc=0; ROOT_ENV="$TMP/root.env" SYNC_APP_DIR="$TMP/sync" bash "$S/sync-env.sh" --force >"$TMP/sync.out" 2>&1 || rc=$?
check "sync-env keeps a root user of this host" "$(cat "$TMP/sync/.env")" "SNOWFLAKE_USER=AGENTS_TABLEAU_KP"
leaks "sync-env never prints the shared secret" "abcdefghijklmnopqrstuvwxyz0123456789" "$TMP/sync.out"
sed -i.bak 's/^SNOWFLAKE_ACCOUNT=.*/SNOWFLAKE_ACCOUNT=org-rotated/' "$TMP/root.env"
rc=0; ROOT_ENV="$TMP/root.env" SYNC_APP_DIR="$TMP/sync" bash "$S/sync-env.sh" >"$TMP/sync.out" 2>&1 || rc=$?
check "sync-env reports a kept key that differs from the root" "$(cat "$TMP/sync.out")" "drift SNOWFLAKE_ACCOUNT"
refute "  the drift line names no value" "$(cat "$TMP/sync.out")" "org-rotated"
check "  and keeps the value" "$(cat "$TMP/sync/.env")" "SNOWFLAKE_ACCOUNT=org-acct"
rc=0; ROOT_ENV="$TMP/root.env" SYNC_APP_DIR="$TMP/sync" bash "$S/sync-env.sh" --refresh=SNOWFLAKE_ACCOUNT >"$TMP/sync.out" 2>&1 || rc=$?
check "sync-env --refresh=KEY replaces that key" "$(cat "$TMP/sync/.env")" "SNOWFLAKE_ACCOUNT=org-rotated"
check "  and leaves the others" "$(cat "$TMP/sync/.env")" "SNOWFLAKE_USER=AGENTS_TABLEAU_KP"

# env writers and snow calls go through the shared libs.
for f in set-edge-secrets rotate-secret e2e-stack; do
  check "$f.sh writes .env keys with env_set" "$(cat "$S/$f.sh")" "env_set"
done
check "set-edge-secrets needs SPCS_BASE first" "$(cat "$S/set-edge-secrets.sh")" "create the service first"
for f in "$S"/*.sh; do
  raw="$(grep -nE '(^|[^_[:alnum:]])snow (sql|spcs)' "$f" | grep -vE '^[0-9]+:[[:space:]]*#' | grep -vE 'info |echo |warn |die ' || true)"
  [[ -z "$raw" ]] && echo "ok   no raw snow call in ${f##*/}" || { echo "FAIL raw snow call in ${f##*/}: $raw"; FAILS=$((FAILS+1)); }
done
refute "service_spec.yml has no stale Step 5 pointer" "$(cat "$ROOT/apps/tableau/service_spec.yml")" "Step 5"
check "service_spec.yml renders the auth mode from .env" "$(cat "$ROOT/apps/tableau/service_spec.yml")" 'TABLEAU_AUTH_MODE: "<env:TABLEAU_AUTH_MODE>"'

# e2e-stack.sh: every policy it uses is created first; the auth policy exists.
st_src="$S/e2e-stack.sh"
check "e2e-stack creates the e2e authentication policy" "$(cat "$st_src")" 'CREATE AUTHENTICATION POLICY IF NOT EXISTS ${E2E_AUTH_POLICY}'
for np in $(grep -oE 'SET NETWORK_POLICY = AGENTS_TABLEAU_[A-Z0-9_]+' "$st_src" | awk '{print $4}' | sort -u); do
  use="$(grep -nE "SET NETWORK_POLICY = ${np}([^A-Z0-9_]|\$)" "$st_src" | head -1 | cut -d: -f1 || true)"
  made="$(grep -nE "(CREATE NETWORK POLICY IF NOT EXISTS ${np}|SHOW NETWORK POLICIES LIKE '${np}')" "$st_src" | head -1 | cut -d: -f1 || true)"
  [[ -n "$made" && "$made" -lt "$use" ]] && echo "ok   e2e-stack creates or checks ${np} before using it" \
    || { echo "FAIL e2e-stack uses ${np} (line $use) before creating or checking it"; FAILS=$((FAILS+1)); }
done

# teardown.sh: policy detach, --drop-ingress-policy, overlays kept unless --purge-overlays.
td_src="$(cat "$S/teardown.sh")"
check "teardown drops network policies through detach_and_drop_policy" "$td_src" "detach_and_drop_policy"
refute "teardown has no raw DROP NETWORK POLICY call" "$td_src" 'drop_sql "DROP NETWORK POLICY'
rc=0; td keypair-service plan --run t1 --drop-ingress-policy >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown refuses --drop-ingress-policy with --run" 1 "$rc"
rc=0; td snowflake-oauth plan --shared --drop-ingress-policy >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown plan --shared --drop-ingress-policy succeeds" 0 "$rc"
check "plan lists the ingress policy" "$(cat "$TMP/td.out")" "ingress policy AGENTS_TABLEAU_INGRESS_POLICY"
check "plan lists the e2e authentication policy" "$(cat "$TMP/td.out")" "shared authentication policy AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU_E2E_AUTH"
check "plan lists the block policy" "$(cat "$TMP/td.out")" "shared policy AGENTS_TABLEAU_E2E_BLOCK_POLICY"
: > "$TMP/td.log"
rc=0; td keypair-service down --run t1 --yes --shared --keep-worker >"$TMP/td.out" 2>&1 || rc=$?
check "down --shared runs every step (only the stubbed workbook fails)" "$(cat "$TMP/td.out")" "1 teardown step(s) failed"
check "down drops the e2e authentication policy" "$(cat "$TMP/td.log")" "DROP AUTHENTICATION POLICY IF EXISTS AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU_E2E_AUTH"
check "down drops the block policy" "$(cat "$TMP/td.log")" "DROP NETWORK POLICY IF EXISTS AGENTS_TABLEAU_E2E_BLOCK_POLICY"
refute "down leaves the ingress policy without the flag" "$(cat "$TMP/td.log")" "AGENTS_TABLEAU_INGRESS_POLICY"
: > "$TMP/td.log"
rc=0; td snowflake-oauth down --yes --shared --keep-worker --drop-ingress-policy >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown down --drop-ingress-policy (long-lived) succeeds against the stub" 0 "$rc"
check "--drop-ingress-policy drops the ingress policy" "$(cat "$TMP/td.log")" "DROP NETWORK POLICY IF EXISTS AGENTS_TABLEAU_INGRESS_POLICY"
check "the overlay is deleted only under --purge-overlays" "$td_src" 'if [[ "$PURGE_OVERLAYS" == 1 ]]; then
  rm_overlay()'
check "run-cycle purges its run overlay" "$(cat "$ROOT/apps/tableau/e2e/run-cycle.sh")" "--purge-overlays"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
