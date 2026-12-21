#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax, and real script runs against snow/curl/wrangler/sf stubs.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/salesforce/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }
# leaks LABEL TEXT — fails when TEXT contains the test secret.
leaks() { if grep -qF -- "$SECRET" <<<"$2"; then echo "FAIL $1 echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   $1 never echoes secrets"; fi; }

boot="$(cat "$S/bootstrap-snowflake.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SFDC_APP_DB.PUBLIC.IMAGE_REPO"
check "service_spec image repo" "$(cat "$ROOT/apps/salesforce/service_spec.yml")" "/public/image_repo/agents-sfdc-app"
for f in validate-env deploy-edge set-edge-secrets smoke-test deploy-spcs deploy-sfdc setup-cert teardown fill-secrets \
         mint-svc-pat set-svc-network-policy lib/e2e-names lib/sf; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
done
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name'
check "set-edge-secrets wrangler secret put" "$(cat "$S/set-edge-secrets.sh")" 'wrangler secret put'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
# Shared libraries (scripts/lib): the wrappers keep the host's names, the libraries hold the logic.
pat="$(cat "$S/mint-svc-pat.sh")"
check "mint-svc-pat sources scripts/lib/pat.sh" "$pat" 'source "$ROOT/scripts/lib/pat.sh"'
check "mint-svc-pat restricts the PAT to AGENTS_SFDC_USER" "$pat" 'ROLE="AGENTS_SFDC_USER"'
check "mint-svc-pat keeps the documented token name" "$pat" "PAT_NAME=AGENTS_SFDC_EDGE"
pol="$(cat "$S/set-svc-network-policy.sh")"
check "set-svc-network-policy sources scripts/lib/svc-policy.sh" "$pol" 'source "$ROOT/scripts/lib/svc-policy.sh"'
check "set-svc-network-policy defaults to the service user" "$pol" "DEFAULT_USER=AGENTS_SFDC_SVC"
check "set-svc-network-policy reads the service log" "$pol" "DEFAULT_SERVICE=AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC"
allsh="$(cat "$S"/*.sh "$S"/lib/*.sh)"
refute "no script appends to .env" "$allsh" '>> "$ENV_FILE"'
refute "no host-local env writer" "$allsh" "open(p, 'w').write(s)"
# snow_sql (scripts/lib/snow.sh) applies -c / SNOWFLAKE_CONNECTION; a raw `snow sql` would skip it.
raw="$(grep -nE '(^|[^_[:alnum:]])snow (sql|spcs)' "$S"/*.sh "$S"/lib/*.sh | grep -vE ':[0-9]+:[[:space:]]*#' || true)"
[[ -z "$raw" ]] && echo "ok   no raw snow sql calls" || { echo "FAIL raw snow call(s): $raw"; FAILS=$((FAILS+1)); }

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
for tool in curl wrangler docker npx; do
  printf '#!/usr/bin/env bash\necho "[stub %s] $*" >> "%s/calls.log"\nexit 0\n' "$tool" "$TMP" > "$TMP/bin/$tool"
  chmod +x "$TMP/bin/$tool"
done
# snow prints $SNOW_STUB_OUT (e.g. a SHOW result) when set.
printf '#!/usr/bin/env bash\necho "[stub snow] $*" >> "%s/calls.log"\n[[ -z "${SNOW_STUB_OUT:-}" ]] || echo "$SNOW_STUB_OUT"\nexit 0\n' "$TMP" > "$TMP/bin/snow"
# sf: the real CLI's version string; no org is logged in.
printf '#!/usr/bin/env bash\ncase "$1" in --version) echo "@salesforce/cli/2.99.0 dryrun";; org) exit 1;; esac\nexit 0\n' > "$TMP/bin/sf"
chmod +x "$TMP/bin/snow" "$TMP/bin/sf"
# A shadowing sf that is not the Salesforce CLI.
mkdir -p "$TMP/fakebin"; printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/fakebin/sf"; chmod +x "$TMP/fakebin/sf"
SECRET="s3cr3t-$$-DO-NOT-ECHO-0123456789abcdef0123"
cat > "$TMP/.env" <<ENV
SNOWFLAKE_ACCOUNT=acct-example
SALESFORCE_AUTH_MODE=external-oauth
SF_ORG_ALIAS=dryrun-org
SALESFORCE_EDGE_URL=https://edge.example.dev
SPCS_BASE=https://svc.snowflakecomputing.app
SPCS_PAT=$SECRET
ALLOWED_ORIGIN=https://x--c.vf.force.com
SALESFORCE_JWT_ISSUER=https://x.my.salesforce.com
SALESFORCE_JWT_AUDIENCE=https://acct-example.snowflakecomputing.com
SNOWFLAKE_AGENTS_ROLE=AGENTS_SFDC_USER
EDGE_SESSION_SECRET=
ENV
chmod 600 "$TMP/.env"
export PATH="$TMP/bin:$PATH"

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/validate-env.sh" 2>&1)" || rc=$?
check "validate-env reports the missing JWT public key" "$out" "SALESFORCE_JWT_PUBLIC_KEY"
if grep -qF "$SECRET" <<<"$out"; then echo "FAIL validate-env echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   validate-env never echoes secrets"; fi

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" 2>&1)" || rc=$?
if grep -qF "$SECRET" <<<"$out"; then echo "FAIL set-edge-secrets echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   set-edge-secrets never echoes secrets"; fi
expect_rc "set-edge-secrets writes one EDGE_SESSION_SECRET" 1 "$(grep -c '^EDGE_SESSION_SECRET=' "$TMP/.env")"
expect_rc "  with a value" 1 "$(grep -c '^EDGE_SESSION_SECRET=.' "$TMP/.env")"
expect_rc "  .env stays 0600" 600 "$(stat -f '%Lp' "$TMP/.env" 2>/dev/null || stat -c '%a' "$TMP/.env")"
check "  keeps the other keys" "$(cat "$TMP/.env")" "SALESFORCE_JWT_AUDIENCE=https://acct-example.snowflakecomputing.com"

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/deploy-sfdc.sh" --dry-run --no-build 2>&1)" || rc=$?
expect_rc "deploy-sfdc --dry-run renders" 0 "$rc"
check "deploy-sfdc renders the edge URL" "$out" "edge=https://edge.example.dev"
if grep -qF "$SECRET" <<<"$out"; then echo "FAIL deploy-sfdc echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   deploy-sfdc never echoes secrets"; fi
git -C "$ROOT" diff --quiet -- apps/salesforce/force-app && echo "ok   tracked placeholders untouched" || { echo "FAIL deploy-sfdc modified force-app in place"; FAILS=$((FAILS+1)); }

rc=0; MODE_ARG=external-oauth bash "$S/teardown.sh" external-oauth plan >/dev/null 2>&1 || rc=$?
echo "info teardown plan rc=$rc (stubbed snow)"
rc=0; bash "$S/teardown.sh" external-oauth down >/dev/null 2>&1 || rc=$?
[[ "$rc" != 0 ]] && echo "ok   teardown down refuses without --yes" || { echo "FAIL teardown down ran without --yes"; FAILS=$((FAILS+1)); }

# sf preflight
sed '/^SF_ORG_ALIAS=/d' "$TMP/.env" > "$TMP/.env.noalias"
rc=0; out="$(ENV_FILE="$TMP/.env.noalias" bash "$S/deploy-sfdc.sh" --dry-run --no-build 2>&1)" || rc=$?
expect_rc "deploy-sfdc dies without SF_ORG_ALIAS" 1 "$rc"; check "  names SF_ORG_ALIAS" "$out" "SF_ORG_ALIAS"
rc=0; out="$(PATH="$TMP/fakebin:$PATH" ENV_FILE="$TMP/.env" bash "$S/deploy-sfdc.sh" --no-build 2>&1)" || rc=$?
expect_rc "deploy-sfdc dies on a shadowing sf" 1 "$rc"; check "  points to which -a sf" "$out" "which -a sf"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/deploy-sfdc.sh" --no-build 2>&1)" || rc=$?
expect_rc "deploy-sfdc dies when the org is not logged in" 1 "$rc"; check "  prints the login command" "$out" "sf org login web --instance-url"

# deploy-spcs --create
rc=0; out="$(SNOW_STUB_OUT='[{"name":"AGENTS_SFDC"}]' ENV_FILE="$TMP/.env" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create refuses an existing service" 1 "$rc"; check "  says it exists" "$out" "already exists"
rc=0; out="$(SNOW_STUB_OUT='[]' ENV_FILE="$TMP/.env" bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs refuses a missing service without --create" 1 "$rc"; check "  points to --create" "$out" "deploy-spcs.sh --create"

# fill-secrets never prints values
cp "$TMP/.env" "$TMP/.env.fill"
printf 'DEFAULT_AGENT_FQN=DB.SCHEMA.AGENT\nSNOWFLAKE_PAT=%s\nSALESFORCE_SHARED_SECRET=%s\n' "$SECRET" "$SECRET" >> "$TMP/.env.fill"
rc=0; out="$(ENV_FILE="$TMP/.env.fill" bash "$S/fill-secrets.sh" 2>&1)" || rc=$?
expect_rc "fill-secrets dry run" 0 "$rc"; check "  lists keys" "$out" "set   DEFAULT_AGENT_FQN"
rc=0; out2="$(ENV_FILE="$TMP/.env.fill" bash "$S/fill-secrets.sh" --apply 2>&1)" || rc=$?
expect_rc "fill-secrets --apply (stubbed snow)" 0 "$rc"
if grep -qF "$SECRET" <<<"$out$out2"; then echo "FAIL fill-secrets echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   fill-secrets never echoes secrets"; fi
sed 's/^SALESFORCE_AUTH_MODE=.*/SALESFORCE_AUTH_MODE=pat/' "$TMP/.env.fill" | sed '/^SALESFORCE_SHARED_SECRET=/d' > "$TMP/.env.pat"
echo 'SALESFORCE_SHARED_SECRET=short' >> "$TMP/.env.pat"
rc=0; ENV_FILE="$TMP/.env.pat" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses a short shared secret in pat mode" 1 "$rc"
printf 'DEFAULT_AGENT_FQN=A.B.C\nALLOWED_ORIGIN=https://x--c.vf.force.com\nSALESFORCE_AUTH_MODE=external-oauth\nSNOWFLAKE_ACCOUNT_NAME=a$$b\n' > "$TMP/.env.dollar"
rc=0; ENV_FILE="$TMP/.env.dollar" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses a value containing \$\$" 1 "$rc"

# e2e guards
rc=0; out="$(bash -c 'ROOT="$1"; source "$1/scripts/lib/log.sh"; source "$1/scripts/lib/guard.sh"; source "$1/apps/salesforce/scripts/lib/e2e-names.sh"
  MODE_ARG=pat; derive_e2e_names; require_not_protected AGENTS_SFDC' _ "$ROOT" 2>&1)" || rc=$?
expect_rc "guard refuses the shared service name" 1 "$rc"; check "  says protected" "$out" "protected"
rc=0; bash "$S/teardown.sh" pat plan --run 'bad;id' >/dev/null 2>&1 || rc=$?
[[ "$rc" != 0 ]] && echo "ok   teardown refuses a bad run id" || { echo "FAIL teardown accepted a bad run id"; FAILS=$((FAILS+1)); }
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$ROOT/apps/salesforce/e2e/run-cycle.sh" pat --run zz9dry --dry-run 2>&1)" || rc=$?
expect_rc "run-cycle refuses a missing overlay" 1 "$rc"; check "  names the overlay" "$out" ".env.e2e.pat-zz9dry"
OV="$ROOT/apps/salesforce/.env.e2e.pat-zz9dry"
[[ ! -e "$OV" ]] || { echo "FAIL $OV already exists; not touching it"; exit 1; }
trap 'rm -rf "$TMP"; rm -f "$OV"' EXIT
{ grep -vE '^(SPCS_BASE|SALESFORCE_EDGE_URL|EDGE_WORKER_NAME)=' "$TMP/.env"
  echo "EDGE_WORKER_NAME=agents-embed-salesforce-pat-e2e-zz9dry"; echo "SPCS_BASE=https://run.example.app"; echo "SALESFORCE_EDGE_URL=https://run-edge.example.dev"; } > "$OV"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$ROOT/apps/salesforce/e2e/run-cycle.sh" pat --run zz9dry --dry-run 2>&1)" || rc=$?
expect_rc "run-cycle refuses an overlay sharing the org" 1 "$rc"; check "  names SF_ORG_ALIAS" "$out" "SF_ORG_ALIAS"
rc=0; ENV_FILE="$TMP/.env" bash "$ROOT/apps/salesforce/e2e/run-cycle.sh" pat --run zz9dry --dry-run --shared-org >/dev/null 2>&1 || rc=$?
expect_rc "run-cycle --dry-run plans with --shared-org" 0 "$rc"
rm -f "$OV"

# set-edge-secrets network flags
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" --privatelink 2>&1)" || rc=$?
check "set-edge-secrets --privatelink targets the privatelink env" "$(cat "$TMP/calls.log")" "--env privatelink"
rc=0; ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" --bogus >/dev/null 2>&1 || rc=$?
expect_rc "set-edge-secrets rejects an unknown flag" 1 "$rc"

# --- stateful stubs: snow answers from $ST, docker prints a digest, npx fails with NPX_FAIL=1 ---
SB="$TMP/sbin"; ST="$TMP/st"; mkdir -p "$SB" "$ST"
cat > "$SB/snow" <<STUB
#!/usr/bin/env bash
T="$TMP"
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
  "SHOW SERVICES LIKE"*) if [[ -f "$st/service" ]]; then echo '[{"name":"AGENTS_SFDC"}]'; else echo '[]'; fi ;;
  "SHOW IMAGE REPOSITORIES"*) echo '[{"name":"IMAGE_REPO","repository_url":"registry.example/agents_sfdc_app_db/public/image_repo"}]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW ENDPOINTS"*) echo '[{"name":"api","ingress_url":"abc123-org-acct.snowflakecomputing.app"}]' ;;
  "DESCRIBE SERVICE"*) echo '[{"spec":"spec:\n  containers:\n  - name: app\n    image: \"/db/public/image_repo/agents-sfdc-app:latest\"\n"}]' ;;
  "SHOW GRANTS TO ROLE"*) cat "$st/grants.json" 2>/dev/null || echo '[]' ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    if grep -qx "${q##* }" "$st/attached" 2>/dev/null; then echo '[{"level":"USER","value":"AGENTS_SFDC_INGRESS_POLICY"}]'
    else echo '[{"level":"","value":""}]'; fi ;;
  "SHOW NETWORK POLICIES LIKE"*) if [[ -f "$st/policy" ]]; then echo '[{"name":"AGENTS_SFDC_INGRESS_POLICY"}]'; else echo '[]'; fi ;;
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
# curl: Cloudflare's list for the policy script; nothing (no edge) for every other URL.
printf '#!/usr/bin/env bash\ncase "$*" in *cloudflare.com/ips-v4*) printf "173.245.48.0/20\\n103.21.244.0/22\\n" ;; esac\nexit 0\n' > "$SB/curl"
chmod +x "$SB"/*
reset_st() { rm -rf "$ST"; mkdir -p "$ST"; : > "$TMP/snow.log"; : > "$TMP/sql.log"; }
SPATH="$SB:$PATH"
D="$TMP/.env.deploy"
{ grep -vE '^(SPCS_BASE|SALESFORCE_EDGE_URL|SNOWFLAKE_ACCOUNT)=' "$TMP/.env"
  echo "SNOWFLAKE_ACCOUNT=org-acct"; echo "SNOWFLAKE_CONNECTION=dryconn"; echo "SALESFORCE_EDGE_URL="; echo "SNOWFLAKE_USER=SOMEONE_ELSE"; } > "$D"
chmod 600 "$D"

# mint-svc-pat (scripts/lib/pat.sh)
reset_st
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/mint-svc-pat.sh" --replace 2>&1)" || rc=$?
expect_rc "mint-svc-pat plan" 0 "$rc"
check "  plans AGENTS_SFDC_EDGE with ROLE_RESTRICTION" "$out" "ADD PROGRAMMATIC ACCESS TOKEN AGENTS_SFDC_EDGE ROLE_RESTRICTION = 'AGENTS_SFDC_USER'"
check "  on AGENTS_SFDC_SVC" "$out" "ALTER USER AGENTS_SFDC_SVC"
refute "  plan mints nothing" "$(cat "$TMP/sql.log")" "ADD PROGRAMMATIC"
leaks "mint-svc-pat" "$out"
rc=0; PATH="$SPATH" ENV_FILE="$D" bash "$S/mint-svc-pat.sh" --user ALICE --replace >/dev/null 2>&1 || rc=$?
expect_rc "mint-svc-pat refuses a user outside AGENTS_SFDC_" 1 "$rc"

# set-svc-network-policy (scripts/lib/svc-policy.sh): the service user, never SNOWFLAKE_USER from .env
reset_st
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/set-svc-network-policy.sh" --nat-cidr 153.45.19.0/24 2>&1)" || rc=$?
expect_rc "set-svc-network-policy dry run" 0 "$rc"
check "  targets AGENTS_SFDC_SVC" "$out" "ALTER USER AGENTS_SFDC_SVC SET NETWORK_POLICY = AGENTS_SFDC_INGRESS_POLICY"
check "  adds --nat-cidr" "$out" "'153.45.19.0/24'"
refute "  ignores SNOWFLAKE_USER" "$out" "SOMEONE_ELSE"
check "  uses SNOWFLAKE_CONNECTION" "$(cat "$TMP/snow.log")" "-c dryconn"
refute "  dry run creates nothing" "$(cat "$TMP/sql.log")" "CREATE NETWORK POLICY"

# deploy-spcs --create: validate warns on a missing SPCS_BASE, grants the endpoint, writes SPCS_BASE, skips the smoke test
reset_st
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" INGRESS_TIMEOUT_SECS=0 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)" || rc=$?
expect_rc "deploy-spcs --create without SPCS_BASE" 0 "$rc"
check "  validate-env only warns about SPCS_BASE" "$out" "SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"
sql="$(cat "$TMP/sql.log")"
check "  creates the service" "$sql" "CREATE SERVICE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC"
check "  grants the endpoint to AGENTS_SFDC_USER" "$sql" "GRANT SERVICE ROLE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SFDC_USER"
check "  grants as SYSADMIN" "$(grep 'ALL_ENDPOINTS_USAGE' "$TMP/snow.log")" "--role SYSADMIN"
expect_rc "  grant comes after CREATE SERVICE" 1 "$(awk '/CREATE SERVICE/{c=NR} /ALL_ENDPOINTS_USAGE/{g=NR} END{print (c && g > c) ? 1 : 0}' "$TMP/sql.log")"
check "  writes SPCS_BASE" "$(cat "$D")" "SPCS_BASE=https://abc123-org-acct.snowflakecomputing.app"
expect_rc "  one SPCS_BASE line" 1 "$(grep -c '^SPCS_BASE=' "$D")"
check "  skips the smoke test without SALESFORCE_EDGE_URL" "$out" "smoke test skipped: SALESFORCE_EDGE_URL is empty"
refute "  every snow call has the connection" "$(grep -v -- '-c dryconn' "$TMP/snow.log" || true)" "sql"
leaks "deploy-spcs --create" "$out"
# --create makes a new service, so a different SPCS_BASE in .env is stale and replaced.
ENV_SET_VAL="https://old.example.app" bash -c 'source "$1/scripts/lib/env-write.sh"; env_set "$2" SPCS_BASE' _ "$ROOT" "$D"
reset_st
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" INGRESS_TIMEOUT_SECS=0 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)" || rc=$?
expect_rc "deploy-spcs --create replaces a stale SPCS_BASE (exit 0)" 0 "$rc"
refute "  the stale SPCS_BASE is gone" "$(cat "$D")" "SPCS_BASE=https://old.example.app"
reset_st; touch "$ST/service"
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/deploy-spcs.sh" --no-build --update-env 2>&1)" || rc=$?
expect_rc "deploy-spcs --update-env (roll)" 0 "$rc"
check "  replaces SPCS_BASE" "$(cat "$D")" "SPCS_BASE=https://abc123-org-acct.snowflakecomputing.app"
check "  roll alters the service" "$(cat "$TMP/sql.log")" "ALTER SERVICE AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC FROM SPECIFICATION"
check "  roll grants the endpoint too" "$(cat "$TMP/sql.log")" "!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SFDC_USER"
# Smoke test: skipped while the edge is not deployed; run with the same connection once it is.
ENV_SET_VAL="https://edge.example.dev" bash -c 'source "$1/scripts/lib/env-write.sh"; env_set "$2" SALESFORCE_EDGE_URL' _ "$ROOT" "$D"
reset_st; touch "$ST/service"
rc=0; out="$(PATH="$SPATH" NPX_FAIL=1 ENV_FILE="$D" bash "$S/deploy-spcs.sh" --no-build 2>&1)" || rc=$?
expect_rc "deploy-spcs roll before the edge exists" 0 "$rc"
check "  skips the smoke test (no Worker)" "$out" "smoke test skipped: the edge is not deployed yet"
reset_st; touch "$ST/service"
rc=0; out="$(PATH="$SPATH" SMOKE_WAIT_S=0 ENV_FILE="$D" bash "$S/deploy-spcs.sh" --no-build 2>&1)" || rc=$?
check "  runs the smoke test once the Worker exists" "$out" "Smoke test"
expect_rc "  smoke test checks READY with SNOWFLAKE_CONNECTION" 2 "$(grep -c 'dryconn.*GET_SERVICE_STATUS' "$TMP/snow.log")"

# validate-env --live: the shared Snowflake checks
reset_st
echo '[{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_SFDC_APP_DB.CONFIG.SNOWFLAKE_PAT"}]' > "$ST/grants.json"
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/validate-env.sh" --live 2>&1 || true)"
check "validate-env --live checks the account" "$out" "snow connection is account ACCT"
check "  flags a secret grant on AGENTS_SFDC_USER" "$out" "AGENTS_SFDC_USER holds grants on secret(s)"
check "  flags a missing endpoint grant" "$out" "holds no service role on AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC"
check "  checks AGENTS_SFDC_SVC's policy" "$out" "AGENTS_SFDC_SVC has no user-level network policy"
leaks "validate-env --live" "$out"

# setup-cert: writes SALESFORCE_JWT_PUBLIC_KEY in place (env_set), once, keeping the file 0600
CERTDIR="$TMP/cert"; mkdir -p "$CERTDIR"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$CERTDIR/k.pem" -out "$CERTDIR/c.crt" -days 1 -subj "/CN=dryrun" >/dev/null 2>&1
cat > "$SB/sf" <<STUB
#!/usr/bin/env bash
case "\$1 \$2" in
  "--version "*) echo "@salesforce/cli/2.99.0 dryrun" ;;
  "org display") echo '{"result":{"connectedStatus": "Connected"}}' ;;
  "project retrieve") mkdir -p force-app/main/default/certs && cp "$CERTDIR/c.crt" force-app/main/default/certs/SnowflakeAgentsCert.crt ;;
esac
exit 0
STUB
chmod +x "$SB/sf"
C="$TMP/.env.cert"; grep -v '^SALESFORCE_JWT_PUBLIC_KEY=' "$D" > "$C"; chmod 600 "$C"
rc=0; PATH="$SPATH" ENV_FILE="$C" bash "$S/setup-cert.sh" >/dev/null 2>&1 || rc=$?
expect_rc "setup-cert appends the key" 0 "$rc"
PATH="$SPATH" ENV_FILE="$C" bash "$S/setup-cert.sh" >/dev/null 2>&1 || true
expect_rc "  a re-run replaces it (one line)" 1 "$(grep -c '^SALESFORCE_JWT_PUBLIC_KEY=' "$C")"
check "  as one quoted line" "$(cat "$C")" 'SALESFORCE_JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n'
expect_rc "  .env stays 0600" 600 "$(stat -f '%Lp' "$C" 2>/dev/null || stat -c '%a' "$C")"
check "  keeps the other keys" "$(cat "$C")" "SNOWFLAKE_CONNECTION=dryconn"
rm -f "$SB/sf"

# teardown --drop-ingress-policy: detaches from AGENTS_SFDC_* users only, then drops
reset_st; touch "$ST/policy"; echo AGENTS_SFDC_SVC > "$ST/attached"
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" --drop-ingress-policy 2>&1 || true)"
check "teardown plan lists the ingress policy" "$out" "exists   network policy AGENTS_SFDC_INGRESS_POLICY"
refute "  policy-only plan touches no e2e stack" "$out" "AGENTS_SFDC_E2E"
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown down --drop-ingress-policy" 0 "$rc"
check "  unsets it from the service user" "$(cat "$TMP/sql.log")" "ALTER USER AGENTS_SFDC_SVC UNSET NETWORK_POLICY"
check "  drops it" "$(cat "$TMP/sql.log")" "DROP NETWORK POLICY IF EXISTS AGENTS_SFDC_INGRESS_POLICY"
reset_st; touch "$ST/policy"; echo ALICE > "$ST/attached"
rc=0; out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "  refuses when a foreign user carries it" 1 "$rc"
refute "  never unsets a foreign user" "$(cat "$TMP/sql.log")" "ALTER USER ALICE"
reset_st; touch "$ST/policy"
out="$(PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" pat plan 2>&1 || true)"
refute "e2e teardown leaves the ingress policy without the flag" "$out" "network policy"
rc=0; PATH="$SPATH" ENV_FILE="$D" bash "$S/teardown.sh" plan >/dev/null 2>&1 || rc=$?
expect_rc "teardown still needs a mode (or --drop-ingress-policy)" 1 "$rc"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
