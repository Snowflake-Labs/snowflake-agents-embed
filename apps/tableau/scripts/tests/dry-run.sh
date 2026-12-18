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

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
