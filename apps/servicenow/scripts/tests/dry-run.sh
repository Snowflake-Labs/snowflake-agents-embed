#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax, and real script runs against snow/curl/wrangler/docker stubs.
# deploy-sn.sh --dry-run runs the real now-sdk build on a rendered temp copy (needs npm ci in apps/servicenow/sn-app).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/servicenow/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }
no_secret() { if grep -qF "$SECRET" <<<"$2"; then echo "FAIL $1 echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   $1 never echoes secrets"; fi; }

boot="$(cat "$S/bootstrap-snowflake.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SN_APP_DB.PUBLIC.IMAGE_REPO"
check "bootstrap External OAuth maps sub" "$boot" "EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'"
check "bootstrap OAuth client secret" "$boot" "AGENTS_SN_APP_DB.CONFIG.OAUTH_CLIENT_SECRET"
spec="$(cat "$ROOT/apps/servicenow/service_spec.yml")"
check "service_spec image repo" "$spec" "/public/image_repo/agents-sn-app"
check "service_spec ships write-back off" "$spec" 'SERVICENOW_ALLOW_WRITEBACK: "false"'
for f in validate-env deploy-edge set-edge-secrets smoke-test deploy-spcs deploy-sn setup-cert run-atf pdi-keepalive \
         teardown fill-secrets set-svc-network-policy mint-svc-pat lib/e2e-names lib/sn; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
done
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
pat_w="$(cat "$S/mint-svc-pat.sh")"
check "mint-svc-pat wraps scripts/lib/pat.sh" "$pat_w" 'source "$ROOT/scripts/lib/pat.sh"'
check "  keeps the PAT name" "$pat_w" "PAT_NAME=AGENTS_SN_EDGE"
check "  ROLE_RESTRICTION role" "$pat_w" 'ROLE="AGENTS_SN_USER"'
pol_w="$(cat "$S/set-svc-network-policy.sh")"
check "set-svc-network-policy wraps scripts/lib/svc-policy.sh" "$pol_w" 'source "$ROOT/scripts/lib/svc-policy.sh"'
check "  defaults to the service user" "$pol_w" "DEFAULT_USER=AGENTS_SN_SVC"
check "  reads the service log" "$pol_w" "DEFAULT_SERVICE=AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN"
refute "setup-cert has no in-place .env writer" "$(cat "$S/setup-cert.sh")" "open(p, 'w')"
refute "set-edge-secrets has no cat > .env writer" "$(cat "$S/set-edge-secrets.sh")" 'cat "$tmp" > "$ENV_FILE"'
for f in deploy-spcs fill-secrets smoke-test set-svc-network-policy; do
  refute "$f.sh calls snow only through snow_sql" "$(grep -v '^[[:space:]]*#' "$S/$f.sh")" "snow sql "
done
check "deploy-spcs exports CONN to the smoke test" "$(cat "$S/deploy-spcs.sh")" "export CONN"
check "deploy-sn re-links an empty jwt_provider" "$(cat "$S/deploy-sn.sh")" 'sn_link_jwt_provider "$SCOPE"'
for f in "$S/bootstrap-snowflake.sql" "$S/setup-cert.sh" "$ROOT/docs/servicenow/servicenow-install.md"; do
  check "${f#"$ROOT"/} blocks privileged roles" "$(cat "$f")" "EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN')"
done
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name'
check "deploy-edge builds the SPA" "$(cat "$S/deploy-edge.sh")" 'npm run build -w packages/servicenow'
check "set-edge-secrets wrangler secret put" "$(cat "$S/set-edge-secrets.sh")" 'wrangler secret put'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
check "deploy-sn installs in CI mode with OAuth" "$(cat "$S/deploy-sn.sh")" 'SN_SDK_NODE_ENV=SN_SDK_CI_INSTALL SN_SDK_AUTH_TYPE=oauth'

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
for tool in curl wrangler docker npx; do
  printf '#!/usr/bin/env bash\necho "[stub %s] $*" >> "%s/calls.log"\nexit 0\n' "$tool" "$TMP" > "$TMP/bin/$tool"
  chmod +x "$TMP/bin/$tool"
done
SECRET="s3cr3t-$$-DO-NOT-ECHO-0123456789abcdef0123"
mkdir -p "$TMP/state"; : > "$TMP/sql.log"
# snow prints $SNOW_STUB_OUT (e.g. a SHOW result) when set. With SNOW_RICH=1 it answers per statement from $TMP/state
# and logs every statement (also the -f file's) to $TMP/sql.log.
cat > "$TMP/bin/snow" <<STUB
#!/usr/bin/env bash
T="$TMP"; TOKEN="$SECRET"
STUB
cat >> "$TMP/bin/snow" <<'STUB'
echo "[stub snow] $*" >> "$T/calls.log"
if [[ -z "${SNOW_RICH:-}" ]]; then [[ -z "${SNOW_STUB_OUT:-}" ]] || echo "$SNOW_STUB_OUT"; exit 0; fi
q=""; f=""
while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; -f) f="$2"; shift 2 ;; *) shift ;; esac; done
[[ -z "$f" ]] || q="$(cat "$f")"
printf '%s\n' "$q" >> "$T/sql.log"
st="$T/state"
case "$q" in
  "SELECT CURRENT_ACCOUNT_NAME()"*) echo '[{"A":"EXAMPLE"}]' ;;
  "SHOW SERVICES LIKE"*) echo '[]' ;;
  "SHOW IMAGE REPOSITORIES"*) echo '[{"name":"IMAGE_REPO","repository_url":"org-acct.registry.snowflakecomputing.com/db/public/image_repo"}]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW ENDPOINTS IN SERVICE"*) echo '[{"name":"app","ingress_url":"abc123-org-acct.snowflakecomputing.app"}]' ;;
  "SHOW NETWORK POLICIES"*) if [[ -f "$st/policy" ]]; then echo "[{\"name\":\"$(cat "$st/policy")\"}]"; else echo '[]'; fi ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(head -1 "$st/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then
      printf '╭─ Error ─────╮\n│ 001492 (42601): Network policy %s cannot be dropped because it is attached │\n│ to USER with name %s. │\n╰─────────────╯\n' "${q##* }" "$u" >&2
      exit 1
    fi
    rm -f "$st/policy" ;;
  "ALTER USER "*" UNSET NETWORK_POLICY")
    u="${q#ALTER USER }"; u="${u%% *}"; { grep -vx "$u" "$st/attached" || true; } > "$st/a.tmp"; mv "$st/a.tmp" "$st/attached" ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    u="${q##* }"
    if grep -qx "$u" "$st/attached" 2>/dev/null; then echo "[{\"level\":\"USER\",\"value\":\"$(cat "$st/policy")\"}]"
    else echo '[{"level":"","value":""}]'; fi ;;
  "SHOW GRANTS TO ROLE "*) cat "$st/grants.json" 2>/dev/null || echo '[]' ;;
  "DESCRIBE NETWORK POLICY "*) echo '[{"name":"ALLOWED_IP_LIST","value":"173.245.48.0/20,153.45.19.0/24"}]' ;;
  *LOGIN_HISTORY*) echo '[]' ;;
  "SHOW SERVICE CONTAINERS"*) echo '[{"container_name":"main"}]' ;;
  *GET_SERVICE_LOGS*) echo '[{"L":"ERROR Incoming request with IP/Token 153.45.19.7 is not allowed to access Snowflake"}]' ;;
  "SHOW USER PROGRAMMATIC ACCESS TOKENS"*) if [[ -f "$st/pat" ]]; then echo '[{"name":"AGENTS_SN_EDGE"}]'; else echo '[]'; fi ;;
  *"ADD PROGRAMMATIC ACCESS TOKEN"*) touch "$st/pat"; echo "[{\"token_name\":\"AGENTS_SN_EDGE\",\"token_secret\":\"$TOKEN\"}]" ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/snow"
# curl answers the Cloudflare list; with SN_STUB=<routes.json> it plays the ServiceNow Table API (sn-stub.py).
cat > "$TMP/bin/curl" <<STUB
#!/usr/bin/env bash
T="$TMP"
STUB
cat >> "$TMP/bin/curl" <<'STUB'
echo "[stub curl] $*" >> "$T/calls.log"
case "$*" in *cloudflare.com/ips-v4*) printf '173.245.48.0/20\n103.21.244.0/22\n'; exit 0 ;; esac
[[ -n "${SN_STUB:-}" ]] || exit 0
exec python3 -I "$T/sn-stub.py" "$@"
STUB
cat > "$TMP/sn-stub.py" <<'PY'
import json, os, re, sys, urllib.parse
args = sys.argv[1:]
method, out, url, body, cfg = "GET", None, None, None, None
i = 0
while i < len(args):
    a = args[i]
    if a in ("-X",): method = args[i + 1]; i += 2; continue
    if a == "-o": out = args[i + 1]; i += 2; continue
    if a == "-K": cfg = args[i + 1]; i += 2; continue
    if a == "--data-binary": body = args[i + 1]; i += 2; continue
    if a in ("-m", "-H", "-w"): i += 2; continue
    if a.startswith("-"): i += 1; continue
    url = a; i += 1
if url is None and cfg:
    m = re.search(r'^url = "(.*)"$', open(cfg).read(), re.M)
    url = m.group(1) if m else ""
routes = json.load(open(os.environ["SN_STUB"]))
log = open(os.path.join(os.path.dirname(os.environ["SN_STUB"]), "sn.log"), "a")
u = urllib.parse.urlsplit(url or "")
q = urllib.parse.parse_qs(u.query)
status, resp = 200, {"result": []}
if u.path.endswith("/oauth_token.do"):
    resp = {"access_token": "stub-token"}
else:
    parts = u.path.split("/")
    table = parts[4] if len(parts) > 4 else ""
    query = q.get("sysparm_query", [""])[0]
    data = ""
    if body and body.startswith("@"):
        data = open(body[1:]).read()
    log.write(f"{method} {table}|{query} {data}\n")
    if method == "GET":
        hit = routes.get(f"{table}|{query}")
        if isinstance(hit, int):
            status, resp = hit, {"error": {"message": "ACL"}}
        elif hit is not None:
            resp = {"result": [hit]}
    elif method == "DELETE":
        status, resp = 204, {}
    else:
        status, resp = (201 if method == "POST" else 200), {"result": {"sys_id": "new1"}}
if out:
    open(out, "w").write(json.dumps(resp))
sys.stdout.write(str(status))
PY
# an SN routes file: table|query -> a result row, or an HTTP status
sn_routes() { printf '%s' "$1" > "$TMP/routes.json"; : > "$TMP/sn.log"; }
# npx fails (a missing Worker) with NPX_FAIL=1.
printf '#!/usr/bin/env bash\necho "[stub npx] $*" >> "%s/calls.log"\n[[ -z "${NPX_FAIL:-}" ]] || exit 1\nexit 0\n' "$TMP" > "$TMP/bin/npx"
# docker push prints a digest, as the registry does.
printf '#!/usr/bin/env bash\necho "[stub docker] $*" >> "%s/calls.log"\n[[ "$1" != push ]] || echo "latest: digest: sha256:%s size: 1"\nexit 0\n' "$TMP" "$(printf 'a%.0s' $(seq 1 64))" > "$TMP/bin/docker"
chmod +x "$TMP/bin/curl" "$TMP/bin/npx" "$TMP/bin/docker"
export SMOKE_WAIT_S=3
cat > "$TMP/.env" <<ENV
SNOWFLAKE_ACCOUNT=acct-example
SERVICENOW_AUTH_MODE=external-oauth
SERVICENOW_INSTANCE_URL=https://dev00001.service-now.com
SERVICENOW_SCOPE=x_9999_sfagents
SERVICENOW_OAUTH_CLIENT_ID=client-id
SERVICENOW_OAUTH_CLIENT_SECRET=$SECRET
SERVICENOW_EDGE_URL=https://edge.example.dev
SPCS_BASE=https://svc.snowflakecomputing.app
SPCS_PAT=$SECRET
ALLOWED_ORIGIN=https://dev00001.service-now.com
SERVICENOW_JWT_AUDIENCE=https://acct-example.snowflakecomputing.com
SERVICENOW_USER_CLAIM=email
SERVICENOW_WRITEBACK_KINDS=openRecord,addWorkNote
SNOWFLAKE_AGENTS_ROLE=AGENTS_SN_USER
EDGE_SESSION_SECRET=
ENV
chmod 600 "$TMP/.env"
export PATH="$TMP/bin:$PATH"

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/validate-env.sh" 2>&1)" || rc=$?
check "validate-env reports the missing JWT public key" "$out" "SERVICENOW_JWT_PUBLIC_KEY"
check "validate-env flags the edge ceiling off" "$out" "SERVICENOW_ALLOW_WRITEBACK is not true"
no_secret "validate-env" "$out"
sed 's/^SERVICENOW_SCOPE=.*/SERVICENOW_SCOPE=sfagents/' "$TMP/.env" > "$TMP/.env.badscope"
rc=0; out="$(ENV_FILE="$TMP/.env.badscope" bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env fails a scope without x_" 1 "$rc"

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" 2>&1)" || rc=$?
no_secret "set-edge-secrets" "$out"
check "set-edge-secrets pushes the JWT audience" "$out" "SERVICENOW_JWT_AUDIENCE"
rc=0; ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" --privatelink >/dev/null 2>&1 || rc=$?
check "set-edge-secrets --privatelink targets the privatelink env" "$(cat "$TMP/calls.log")" "--env privatelink"
rc=0; ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" --bogus >/dev/null 2>&1 || rc=$?
expect_rc "set-edge-secrets rejects an unknown flag" 1 "$rc"

# deploy-sn: render + real offline build, repo untouched
APP="$ROOT/apps/servicenow/sn-app"
sum() { (cd "$APP" && find . -path ./node_modules -prune -o -path ./dist -prune -o -path ./target -prune -o -path ./.now -prune -o -type f -print0 \
  | sort -z | xargs -0 shasum | shasum); }
if [[ -x "$APP/node_modules/.bin/now-sdk" ]]; then
  before="$(sum)"
  rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/deploy-sn.sh" --dry-run 2>&1)" || rc=$?
  expect_rc "deploy-sn --dry-run renders and builds" 0 "$rc"
  check "  renders the scope" "$out" "scope=x_9999_sfagents"
  check "  builds the records" "$out" "record file(s)"
  no_secret "deploy-sn" "$out"
  [[ "$(sum)" == "$before" ]] && echo "ok   deploy-sn leaves apps/servicenow/sn-app untouched" || { echo "FAIL deploy-sn modified sn-app"; FAILS=$((FAILS+1)); }
else
  echo "skip deploy-sn --dry-run (run npm ci in apps/servicenow/sn-app)"
fi
rc=0; out="$(ENV_FILE="$TMP/.env.badscope" bash "$S/deploy-sn.sh" --dry-run 2>&1)" || rc=$?
expect_rc "deploy-sn refuses a bad scope" 1 "$rc"; check "  names SERVICENOW_SCOPE" "$out" "SERVICENOW_SCOPE"
rc=0; ENV_FILE="$TMP/.env" bash "$S/deploy-sn.sh" --create --update >/dev/null 2>&1 || rc=$?
expect_rc "deploy-sn refuses --create with --update" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/deploy-sn.sh" --dry-run --skip-build 2>&1)" || rc=$?
check "  plans the connection properties" "$out" "would set x_9999_sfagents.edge_url = https://edge.example.dev"
if grep -q 'allow_writeback\|writeback_kinds' <<<"$out"; then echo "FAIL deploy-sn touches write-back without --e2e-users"; FAILS=$((FAILS+1)); \
else echo "ok   deploy-sn leaves write-back at deny without --e2e-users"; fi
printf 'SN_AGENT_USER=sn_e2e_agent\nSN_AGENT_PASSWORD=%s\n' "$SECRET" > "$TMP/.env.test"
rc=0; out="$(ENV_FILE="$TMP/.env" TEST_ENV_FILE="$TMP/.env.test" bash "$S/deploy-sn.sh" --dry-run --e2e-users --skip-build 2>&1)" || rc=$?
expect_rc "deploy-sn --dry-run --e2e-users plans the e2e ceiling" 0 "$rc"
check "  opens all kinds" "$out" "writeback_kinds = openRecord,openList,openUrl,addWorkNote,addComment,updateField,createRecord"
check "  plans the users" "$out" "would create or update sn_e2e_agent"
no_secret "deploy-sn --e2e-users dry run" "$out"
sed 's/^SERVICENOW_WRITEBACK_KINDS=.*/SERVICENOW_WRITEBACK_KINDS=deleteRecord/' "$TMP/.env" > "$TMP/.env.badkind"
rc=0; out="$(ENV_FILE="$TMP/.env.badkind" bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env refuses an unknown kind" 1 "$rc"
# a live run with a stubbed curl: the token request fails closed without printing the client secret
if [[ -x "$APP/node_modules/.bin/now-sdk" ]]; then
  rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/deploy-sn.sh" --create --skip-build 2>&1)" || rc=$?
  expect_rc "deploy-sn dies when the OAuth token request fails" 1 "$rc"; check "  says so" "$out" "OAuth token request"
  no_secret "deploy-sn (token failure)" "$out"
fi

# lib/sn.sh helpers
out="$(bash -c 'ENV_FILE="$2"; source "$1/scripts/lib/env.sh"; source "$1/scripts/lib/log.sh"; source "$1/apps/servicenow/scripts/lib/sn.sh"
  sn_json a "q\"uo\\te" b "x"' _ "$ROOT" "$TMP/.env")"
check "sn_json escapes" "$out" '{"a": "q\"uo\\te", "b": "x"}'
printf 'SERVICENOW_INSTANCE_URL=http://insecure.example\n' > "$TMP/.env.http"
rc=0; bash -c 'ENV_FILE="$2"; source "$1/scripts/lib/env.sh"; source "$1/scripts/lib/log.sh"; source "$1/apps/servicenow/scripts/lib/sn.sh"; sn_init' _ "$ROOT" "$TMP/.env.http" >/dev/null 2>&1 || rc=$?
expect_rc "sn_init refuses a non-https instance" 1 "$rc"

# deploy-spcs --create
rc=0; out="$(SNOW_STUB_OUT='[{"name":"AGENTS_SN"}]' ENV_FILE="$TMP/.env" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create refuses an existing service" 1 "$rc"; check "  says it exists" "$out" "already exists"
rc=0; out="$(SNOW_STUB_OUT='[]' ENV_FILE="$TMP/.env" bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs refuses a missing service without --create" 1 "$rc"; check "  points to --create" "$out" "deploy-spcs.sh --create"
sed 's/^SERVICENOW_AUTH_MODE=.*/SERVICENOW_AUTH_MODE=snowflake-oauth/' "$TMP/.env" > "$TMP/.env.sfoauth"
rc=0; out="$(SNOW_STUB_OUT='[]' ENV_FILE="$TMP/.env.sfoauth" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create snowflake-oauth needs OAUTH_CLIENT_ID" 1 "$rc"; check "  names it" "$out" "OAUTH_CLIENT_ID"

# fill-secrets never prints values
cp "$TMP/.env" "$TMP/.env.fill"
printf 'DEFAULT_AGENT_FQN=DB.SCHEMA.AGENT\nSNOWFLAKE_PAT=%s\nSERVICENOW_SHARED_SECRET=%s\n' "$SECRET" "$SECRET" >> "$TMP/.env.fill"
rc=0; out="$(ENV_FILE="$TMP/.env.fill" bash "$S/fill-secrets.sh" 2>&1)" || rc=$?
expect_rc "fill-secrets dry run" 0 "$rc"; check "  lists keys" "$out" "set   DEFAULT_AGENT_FQN"
rc=0; out2="$(ENV_FILE="$TMP/.env.fill" bash "$S/fill-secrets.sh" --apply 2>&1)" || rc=$?
expect_rc "fill-secrets --apply (stubbed snow)" 0 "$rc"
no_secret "fill-secrets" "$out$out2"
sed 's/^SERVICENOW_AUTH_MODE=.*/SERVICENOW_AUTH_MODE=pat/' "$TMP/.env.fill" | sed '/^SERVICENOW_SHARED_SECRET=/d' > "$TMP/.env.pat"
echo 'SERVICENOW_SHARED_SECRET=short' >> "$TMP/.env.pat"
rc=0; ENV_FILE="$TMP/.env.pat" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses a short shared secret in pat mode" 1 "$rc"
sed 's/^SERVICENOW_AUTH_MODE=.*/SERVICENOW_AUTH_MODE=snowflake-oauth/' "$TMP/.env.fill" > "$TMP/.env.fill-oauth"
rc=0; out="$(ENV_FILE="$TMP/.env.fill-oauth" bash "$S/fill-secrets.sh" 2>&1)" || rc=$?
expect_rc "fill-secrets snowflake-oauth needs OAUTH_CLIENT_SECRET" 1 "$rc"; check "  names it" "$out" "OAUTH_CLIENT_SECRET"

# e2e guards and teardown
rc=0; out="$(bash -c 'ROOT="$1"; source "$1/scripts/lib/log.sh"; source "$1/scripts/lib/guard.sh"; source "$1/apps/servicenow/scripts/lib/e2e-names.sh"
  MODE_ARG=pat; derive_e2e_names; require_not_protected AGENTS_SN' _ "$ROOT" 2>&1)" || rc=$?
expect_rc "guard refuses the shared service name" 1 "$rc"; check "  says protected" "$out" "protected"
out="$(bash -c 'ROOT="$1"; source "$1/scripts/lib/log.sh"; source "$1/apps/servicenow/scripts/lib/e2e-names.sh"
  MODE_ARG=snowflake-oauth; RUN_ID=ab12; derive_e2e_names; echo "$SERVICE $WORKER $OAUTH_INT"' _ "$ROOT")"
check "e2e names carry the run id" "$out" "AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN_E2E_SFOAUTH_E2E_AB12 agents-embed-servicenow-sfoauth-e2e-ab12 AGENTS_SN_E2E_OAUTH_AB12"
grep -vE '^SERVICENOW_INSTANCE_URL=' "$TMP/.env" > "$TMP/.env.noinst"
rc=0; ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" external-oauth plan >/dev/null 2>&1 || rc=$?
echo "info teardown plan rc=$rc (stubbed snow)"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" pat down 2>&1)" || rc=$?
expect_rc "teardown down refuses without --yes" 1 "$rc"; check "  says --yes" "$out" "--yes"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown needs the mode first" 1 "$rc"; check "  prints the usage" "$out" "usage: teardown.sh <external-oauth"
rc=0; ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" pat plan --run 'bad;id' >/dev/null 2>&1 || rc=$?
[[ "$rc" != 0 ]] && echo "ok   teardown refuses a bad run id" || { echo "FAIL teardown accepted a bad run id"; FAILS=$((FAILS+1)); }

# argument handling of the rest
for f in run-atf pdi-keepalive smoke-test setup-cert; do
  rc=0; ENV_FILE="$TMP/.env" bash "$S/$f.sh" --bogus >/dev/null 2>&1 || rc=$?
  [[ "$rc" != 0 ]] && echo "ok   $f.sh rejects an unknown flag" || { echo "FAIL $f.sh accepted --bogus"; FAILS=$((FAILS+1)); }
done
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/setup-cert.sh" --print 2>&1)" || rc=$?
expect_rc "setup-cert --print without a key fails" 1 "$rc"; check "  says run setup-cert" "$out" "run setup-cert.sh first"

# ---- stateful snow (SNOW_RICH=1) and ServiceNow (SN_STUB) cases ----
reset_state() { rm -rf "$TMP/state"; mkdir -p "$TMP/state"; : > "$TMP/sql.log"; : > "$TMP/calls.log"; }
export SNOW_RICH=1

# mint-svc-pat.sh
sed 's/^SPCS_PAT=.*/SPCS_PAT=/' "$TMP/.env" > "$TMP/.env.mint"; chmod 600 "$TMP/.env.mint"
reset_state
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/mint-svc-pat.sh" 2>&1)" || rc=$?
expect_rc "mint-svc-pat refuses when SPCS_PAT is set" 1 "$rc"; check "  points to --replace" "$out" "--replace"
rc=0; out="$(ENV_FILE="$TMP/.env.mint" bash "$S/mint-svc-pat.sh" 2>&1)" || rc=$?
expect_rc "mint-svc-pat plans by default" 0 "$rc"
check "  restricts the PAT to the host role" "$out" "ALTER USER AGENTS_SN_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_SN_EDGE ROLE_RESTRICTION = 'AGENTS_SN_USER'"
[[ ! -s "$TMP/sql.log" ]] && echo "ok   mint-svc-pat plan runs no SQL" || { echo "FAIL mint-svc-pat plan ran SQL"; FAILS=$((FAILS+1)); }
rc=0; ENV_FILE="$TMP/.env.mint" bash "$S/mint-svc-pat.sh" --user ALICE >/dev/null 2>&1 || rc=$?
expect_rc "mint-svc-pat refuses a non-AGENTS_SN_ user" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env.mint" bash "$S/mint-svc-pat.sh" --apply 2>&1)" || rc=$?
expect_rc "mint-svc-pat --apply (stubbed snow)" 0 "$rc"
check "  writes SPCS_PAT" "$(grep -c "^SPCS_PAT=$SECRET\$" "$TMP/.env.mint")" "1"
check "  keeps .env at 0600" "$(stat -f '%Lp' "$TMP/.env.mint" 2>/dev/null || stat -c '%a' "$TMP/.env.mint")" "600"
no_secret "mint-svc-pat --apply" "$out"

# set-svc-network-policy.sh (wrapper)
reset_state
rc=0; ENV_FILE="$TMP/.env" bash "$S/set-svc-network-policy.sh" --user ALICE >/dev/null 2>&1 || rc=$?
expect_rc "set-svc-network-policy refuses a non-AGENTS_SN_ user" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-svc-network-policy.sh" 2>&1)" || rc=$?
expect_rc "set-svc-network-policy dry run" 0 "$rc"
check "  targets the service user" "$out" "ALTER USER AGENTS_SN_SVC SET NETWORK_POLICY = AGENTS_SN_INGRESS_POLICY"
check "  keeps the NAT range already on the policy" "$out" "'153.45.19.0/24'"
check "  reads the service log for refusals" "$out" "service log refusal from 153.45.19.7: candidate 153.45.19.0/24"
refute "  dry run changes nothing" "$(cat "$TMP/sql.log")" "ALTER USER"

# setup-cert.sh: --print / --print-key / exclusivity
KEYB="MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAstub+key/body=="
cp "$TMP/.env" "$TMP/.env.key"
printf 'SERVICENOW_JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\\n%s\\n-----END PUBLIC KEY-----\\n"\n' "$KEYB" >> "$TMP/.env.key"
rc=0; out="$(ENV_FILE="$TMP/.env.key" bash "$S/setup-cert.sh" --print 2>&1)" || rc=$?
expect_rc "setup-cert --print" 0 "$rc"
check "  blocks privileged roles" "$out" "EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN')"
check "  embeds the key body" "$out" "EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '$KEYB'"
rc=0; out="$(ENV_FILE="$TMP/.env.key" bash "$S/setup-cert.sh" --print-key 2>/dev/null)" || rc=$?
expect_rc "setup-cert --print-key" 0 "$rc"
[[ "$out" == "$KEYB" ]] && echo "ok   setup-cert --print-key prints only the body" || { echo "FAIL setup-cert --print-key printed: $out"; FAILS=$((FAILS+1)); }
rc=0; out="$(ENV_FILE="$TMP/.env.key" bash "$S/setup-cert.sh" --print --link 2>&1)" || rc=$?
expect_rc "setup-cert flags are exclusive" 1 "$rc"; check "  says so" "$out" "exclusive"
check "setup-cert writes .env through env_set" "$(cat "$S/setup-cert.sh")" 'env_set "$ENV_FILE" SERVICENOW_JWT_PUBLIC_KEY'

# setup-cert.sh --link against the stubbed instance
export SN_STUB="$TMP/routes.json"
PROP='sys_properties|name=x_9999_sfagents.jwt_provider'
PROV='jwt_provider|name=Snowflake Agents (x_9999_sfagents)'
sn_routes "{\"$PROP\": {\"sys_id\": \"prop1\", \"value\": \"\"}, \"$PROV\": {\"sys_id\": \"jp1\"}}"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/setup-cert.sh" --link 2>&1)" || rc=$?
expect_rc "setup-cert --link links an existing provider" 0 "$rc"
check "  PATCHes the property with the provider" "$(cat "$TMP/sn.log")" 'PATCH sys_properties| {"value": "jp1"}'
refute "  creates no certificate" "$(cat "$TMP/sn.log")" "POST sys_certificate"
no_secret "setup-cert --link" "$out"
sn_routes "{\"$PROP\": {\"sys_id\": \"prop1\", \"value\": \"jp1\"}, \"$PROV\": {\"sys_id\": \"jp1\"}}"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/setup-cert.sh" --link 2>&1)" || rc=$?
check "setup-cert --link reports an existing link" "$out" "already points at jp1"
sn_routes "{\"$PROP\": {\"sys_id\": \"prop1\", \"value\": \"\"}}"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/setup-cert.sh" --link 2>&1)" || rc=$?
expect_rc "setup-cert --link without a provider fails" 1 "$rc"; check "  says run setup-cert without --link" "$out" "without --link"
refute "  changes nothing" "$(cat "$TMP/sn.log")" "PATCH"
sn_routes '{}'
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/setup-cert.sh" --link 2>&1)" || rc=$?
expect_rc "setup-cert --link before the app is installed fails" 1 "$rc"; check "  says install the app first" "$out" "install the scoped app first"

# lib/sn.sh sn_scope_id and sn_link_jwt_provider
scope_id() { bash -c 'ENV_FILE="$2"; source "$1/scripts/lib/env.sh"; source "$1/scripts/lib/log.sh"; source "$1/apps/servicenow/scripts/lib/sn.sh"
  sn_init; trap sn_cleanup EXIT; printf "id=%s\n" "$(sn_scope_id x_9999_sfagents)"' _ "$ROOT" "$TMP/.env" 2>&1; }
sn_routes '{"sys_scope|scope=x_9999_sfagents": 403, "sys_app|scope=x_9999_sfagents": {"sys_id": "app1"}}'
check "sn_scope_id falls back to sys_app" "$(scope_id)" "id=app1"
sn_routes '{"sys_scope|scope=x_9999_sfagents": {"sys_id": "scope1"}}'
check "sn_scope_id reads sys_scope" "$(scope_id)" "id=scope1"
sn_routes '{}'
check "sn_scope_id is empty when not installed" "$(scope_id)" "id="
sn_routes '{"sys_scope|scope=x_9999_sfagents": 403, "sys_app|scope=x_9999_sfagents": 403}'
rc=0; out="$(scope_id)" || rc=$?
check "sn_scope_id names the scope when both tables refuse" "$out" "cannot tell whether x_9999_sfagents is installed"
check "  names the access needed" "$out" "a table read ACL on sys_scope or sys_app"
sn_routes "{\"$PROV\": {\"sys_id\": \"jp1\"}}"
out="$(bash -c 'ENV_FILE="$2"; source "$1/scripts/lib/env.sh"; source "$1/scripts/lib/log.sh"; source "$1/apps/servicenow/scripts/lib/sn.sh"
  sn_init; trap sn_cleanup EXIT; sn_link_jwt_provider x_9999_sfagents && echo "linked=$SN_JWT_PROVIDER"' _ "$ROOT" "$TMP/.env" 2>&1)"
check "sn_link_jwt_provider creates the property when absent" "$out$(cat "$TMP/sn.log")" 'POST sys_properties| {"name": "x_9999_sfagents.jwt_provider", "value": "jp1", "type": "string"}'
check "  sets SN_JWT_PROVIDER" "$out" "linked=jp1"
unset SN_STUB

# deploy-spcs.sh --create: SPCS_BASE, smoke skip, CONN
INGRESS="https://abc123-org-acct.snowflakecomputing.app"
sed -e 's/^SPCS_BASE=.*/SPCS_BASE=/' -e 's/^SERVICENOW_EDGE_URL=.*/SERVICENOW_EDGE_URL=/' "$TMP/.env" > "$TMP/.env.create"
echo "SNOWFLAKE_CONNECTION=stubconn" >> "$TMP/.env.create"; chmod 600 "$TMP/.env.create"
reset_state
rc=0; out="$(ENV_FILE="$TMP/.env.create" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create (stubbed snow and docker)" 0 "$rc"
check "  writes the ingress URL to SPCS_BASE" "$(grep '^SPCS_BASE=' "$TMP/.env.create")" "SPCS_BASE=$INGRESS"
check "  skips the smoke test without an edge URL" "$out" "smoke test skipped: SERVICENOW_EDGE_URL is empty"
check "  uses SNOWFLAKE_CONNECTION from .env" "$(cat "$TMP/calls.log")" "sql -c stubconn"
check "  logs in to the registry on that connection" "$(cat "$TMP/calls.log")" "spcs image-registry login -c stubconn"
no_secret "deploy-spcs --create" "$out"
sed -e 's#^SPCS_BASE=.*#SPCS_BASE=https://old.snowflakecomputing.app#' -e 's#^SERVICENOW_EDGE_URL=.*#SERVICENOW_EDGE_URL=https://edge.example.dev#' \
  "$TMP/.env.create" > "$TMP/.env.create2"; chmod 600 "$TMP/.env.create2"
reset_state
rc=0; out="$(NPX_FAIL=1 ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create with a different SPCS_BASE" 0 "$rc"
refute "  replaces the stale one" "$(grep '^SPCS_BASE=' "$TMP/.env.create2")" "SPCS_BASE=https://old.snowflakecomputing.app"
check "  skips the smoke test until the Worker exists" "$out" "the Worker agents-embed-servicenow is not deployed yet"
reset_state
rc=0; out="$(NPX_FAIL=1 ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" --create --update-env --no-build --skip-validate 2>&1)" || rc=$?
check "deploy-spcs --create --update-env overwrites SPCS_BASE" "$(grep '^SPCS_BASE=' "$TMP/.env.create2")" "SPCS_BASE=$INGRESS"
reset_state
rc=0; out="$(ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" -c otherconn --create --no-build --skip-validate 2>&1)" || rc=$?
check "deploy-spcs runs the smoke test once the edge exists" "$out" "Smoke test"
check "  passes -c to the smoke test" "$(grep GET_SERVICE_STATUS "$TMP/calls.log" | tail -1)" "-c otherconn"
rc=0; out="$(ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" --update-env --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --update-env needs --create" 1 "$rc"

# validate-env.sh --live runs the read-only Snowflake checks
reset_state
mkdir -p "$TMP/state"; echo AGENTS_SN_INGRESS_POLICY > "$TMP/state/policy"; echo AGENTS_SN_SVC > "$TMP/state/attached"
echo '[{"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN.ALL_ENDPOINTS_USAGE"},{"privilege":"USAGE","granted_on":"AGENT","name":"DB.SCHEMA.AGENT"}]' > "$TMP/state/grants.json"
cp "$TMP/.env.fill" "$TMP/.env.live"
rc=0; out="$(ENV_FILE="$TMP/.env.live" bash "$S/validate-env.sh" --live -c stubconn 2>&1)" || rc=$?
check "validate-env --live checks the account" "$out" "ok    snow connection is account EXAMPLE"
check "  the agent grant" "$out" "ok    AGENTS_SN_USER has USAGE on agent DB.SCHEMA.AGENT"
check "  the endpoint grant" "$out" "ok    AGENTS_SN_USER holds a service role on AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN"
check "  no secret grants" "$out" "ok    AGENTS_SN_USER holds no secret grants"
check "  the service user's policy" "$out" "ok    AGENTS_SN_SVC uses network policy AGENTS_SN_INGRESS_POLICY"
check "  on the -c connection" "$(cat "$TMP/calls.log")" "sql -c stubconn"
no_secret "validate-env --live" "$out"
rc=0; ENV_FILE="$TMP/.env" bash "$S/validate-env.sh" -c >/dev/null 2>&1 || rc=$?
expect_rc "validate-env -c needs a value" 2 "$rc"

# teardown.sh --drop-ingress-policy
reset_state
echo AGENTS_SN_INGRESS_POLICY > "$TMP/state/policy"; printf 'SN_E2E_AGENT\nAGENTS_SN_SVC\n' > "$TMP/state/attached"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown --drop-ingress-policy plans without a mode" 0 "$rc"
check "  lists the policy" "$out" "exists   network policy AGENTS_SN_INGRESS_POLICY"
refute "  plan drops nothing" "$(cat "$TMP/sql.log")" "DROP NETWORK POLICY"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" down --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown down --drop-ingress-policy needs --yes" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown down --yes --drop-ingress-policy" 0 "$rc"
check "  unsets it from the e2e user first" "$(cat "$TMP/sql.log")" "ALTER USER SN_E2E_AGENT UNSET NETWORK_POLICY"
check "  and from the service user" "$(cat "$TMP/sql.log")" "ALTER USER AGENTS_SN_SVC UNSET NETWORK_POLICY"
[[ ! -f "$TMP/state/policy" ]] && echo "ok   teardown dropped the policy" || { echo "FAIL teardown left the policy"; FAILS=$((FAILS+1)); }
refute "  touches no service" "$(cat "$TMP/sql.log")" "DROP SERVICE"
reset_state
echo AGENTS_SN_INGRESS_POLICY > "$TMP/state/policy"; echo ALICE > "$TMP/state/attached"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown leaves a foreign user's policy and fails" 1 "$rc"
check "  names the user" "$out" "attached to user ALICE, which is not one of ours"
refute "  never unsets it" "$(cat "$TMP/sql.log")" "ALTER USER ALICE"
reset_state
echo AGENTS_SN_INGRESS_POLICY > "$TMP/state/policy"
rc=0; out="$(ENV_FILE="$TMP/.env.noinst" bash "$S/teardown.sh" pat plan 2>&1)" || rc=$?
refute "teardown without --drop-ingress-policy leaves the policy alone" "$out$(cat "$TMP/sql.log")" "NETWORK POLICIES"
unset SNOW_RICH

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
