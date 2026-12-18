#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax, and real script runs against snow/curl/npx/docker/forge/node stubs.
# Nothing live: every network call goes to a stub, and every file a script writes lives in a temp dir.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/jira/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }

# --- static ---
boot="$(cat "$S/bootstrap-snowflake.sql")"
spec="$(cat "$ROOT/apps/jira/service_spec.yml")"
oauth="$(cat "$S/create-oauth-integration.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_JIRA_APP_DB.PUBLIC.IMAGE_REPO"
check "bootstrap creates the state table" "$boot" "CREATE TABLE IF NOT EXISTS AGENTS_JIRA_APP_DB.STATE.JIRA_STATE"
check "bootstrap allows api.atlassian.com egress" "$boot" "'api.atlassian.com:443'"
for r in "ROLE IF NOT EXISTS AGENTS_JIRA_USER" "ROLE IF NOT EXISTS AGENTS_JIRA_PORTAL" "USER IF NOT EXISTS AGENTS_JIRA_SVC"; do
  check "bootstrap CREATE $r" "$boot" "CREATE $r"
done
check "service_spec image repo" "$spec" "/public/image_repo/agents-jira-app"
check "service_spec ceiling has all 7 kinds" "$spec" "JIRA_WRITEBACK_KINDS: addComment,updateFields,createIssue,linkIssues,transitionIssue,openIssue,searchJql"
check "service_spec state table" "$spec" "JIRA_STATE_TABLE: AGENTS_JIRA_APP_DB.STATE.JIRA_STATE"
check "service_spec maps ALLOWED_ORIGINS to ALLOWED_ORIGIN" "$spec" "envVarName: ALLOWED_ORIGIN"
refute "service_spec holds no literal credential" "$spec" "secret_string: "
# Every secret the spec mounts must exist from bootstrap.
for obj in $(grep -oE 'AGENTS_JIRA_APP_DB\.CONFIG\.[A-Z_]+' <<<"$spec" | sort -u); do
  check "bootstrap creates $obj" "$boot" "CREATE SECRET IF NOT EXISTS $obj"
done
for k in "TYPE = EXTERNAL_OAUTH" "EXTERNAL_OAUTH_TYPE = CUSTOM" "EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'" \
         "EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'" "EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE'" \
         "EXTERNAL_OAUTH_ALLOWED_ROLES_LIST" "EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2"; do
  check "integration SQL: $k" "$oauth" "$k"
done
check "names.sh integration name" "$(cat "$S/lib/names.sh")" "JIRA_OAUTH_INT=JIRA_EDGE_OAUTH"
check "mint-svc-pat restricts the role" "$(cat "$S/mint-svc-pat.sh")" "ROLE_RESTRICTION = '\${ROLE}'"
check "mint-svc-pat role is AGENTS_JIRA_USER" "$(cat "$S/mint-svc-pat.sh")" 'ROLE="AGENTS_JIRA_USER"'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
for f in "$S"/*.sh "$S"/lib/*.sh; do
  if bash -n "$f"; then echo "ok   syntax ${f#"$S"/}"; else echo "FAIL syntax ${f#"$S"/}"; FAILS=$((FAILS+1)); fi
done
for f in deploy-spcs deploy-edge deploy-forge set-edge-secrets create-oauth-integration fill-secrets mint-svc-pat sync-env teardown; do
  check "$f.sh uses set -euo pipefail" "$(cat "$S/$f.sh")" "set -euo pipefail"
done

# --- stubs ---
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/secrets" "$T/node-old" "$T/node-new"
: > "$T/calls.log"; : > "$T/deleted"
cat > "$T/bin/curl" <<STUB
#!/usr/bin/env bash
T="$T"
STUB
cat >> "$T/bin/curl" <<'STUB'
out=""; method=GET; url=""; wfmt=""; cfg=0; all="$*"
while [[ $# -gt 0 ]]; do
  case "$1" in -o) out="$2"; shift 2 ;; -w) wfmt="$2"; shift 2 ;; -X) method="$2"; shift 2 ;; -K) cfg=1; shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac
done
(( cfg )) && cat >> "$T/stdin.log"
echo "[stub curl] $all" >> "$T/calls.log"
code=000; body=""
case "$method $url" in
  "GET "*/rest/api/3/project/search*)
    code=200
    keys=""; for k in SFAGT1 SAM1 SMS SFJSMX OTHER1 SFAGTX; do grep -qx "$k" "$T/deleted" || keys="$keys\"$k\" "; done
    body="{\"isLast\":true,\"values\":[$(printf '%s' "$keys" | sed 's/" "/"},{"key":"/g; s/^"/{"key":"/; s/" $/"}/')]}"
    [[ -n "$keys" ]] || body='{"isLast":true,"values":[]}' ;;
  "DELETE "*/rest/api/3/project/*) k="${url##*/project/}"; k="${k%%\?*}"; echo "$k" >> "$T/deleted"; code=204 ;;
  "GET "*/rest/api/3/project/*) k="${url##*/project/}"; if grep -qx "$k" "$T/deleted"; then code=404; else code=200; fi ;;
  "POST "*/admin/v2/orgs/*/workspaces)
    code=200
    body='{"data":[{"id":"1","type":"workspace","attributes":{"typeKey":"jira-software","hostUrl":"https://your-site-sandbox.atlassian.net"}}],"links":{}}' ;;
esac
[[ -n "$out" && "$out" != /dev/null ]] && printf '%s' "$body" > "$out"
[[ -n "$wfmt" ]] && printf '%s' "$code"
exit 0
STUB
cat > "$T/bin/snow" <<STUB
#!/usr/bin/env bash
T="$T"
STUB
cat >> "$T/bin/snow" <<'STUB'
echo "[stub snow] $*" >> "$T/calls.log"
q=""; f=""
while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; -f) f="$2"; shift 2 ;; *) shift ;; esac; done
[[ -z "$f" ]] || cp "$f" "$T/snow-$(ls "$T" | grep -c '^snow-').sql"
case "$q" in
  "SHOW SERVICES"*) echo "${SNOW_SERVICES:-[]}" ;;
  "SHOW IMAGE REPOSITORIES"*) echo '[{"name":"IMAGE_REPO","repository_url":"org-acct.registry.snowflakecomputing.com/agents_jira_app_db/public/image_repo"}]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  *CURRENT_ACCOUNT_NAME*) echo '[{"A":"ACCT_X"}]' ;;
  "SHOW "*|"DESCRIBE "*) echo '[]' ;;
esac
exit 0
STUB
cat > "$T/bin/npx" <<STUB
#!/usr/bin/env bash
T="$T"
STUB
cat >> "$T/bin/npx" <<'STUB'
echo "[stub npx] $*" >> "$T/calls.log"
case "$*" in
  *"secret put"*) set -- $*; while [[ "$1" != put ]]; do shift; done; cat > "$T/secrets/$2" ;;
  *"deployments list"*) [[ ! -f "$T/worker-deleted" ]] || exit 1 ;;
  *"wrangler delete"*) touch "$T/worker-deleted" ;;
  *"wrangler deploy"*) [[ ! -f wrangler.deploy.tmp.json ]] || cp wrangler.deploy.tmp.json "$T/rendered.json" ;;
  *"secret list"*) echo '[]' ;;
esac
exit 0
STUB
cat > "$T/bin/docker" <<STUB
#!/usr/bin/env bash
echo "[stub docker] \$*" >> "$T/calls.log"
[[ "\$1" != push ]] || echo "latest: digest: sha256:$(printf '%064d' 0 | tr 0 a) size: 1234"
exit 0
STUB
cat > "$T/bin/forge" <<STUB
#!/usr/bin/env bash
echo "[stub forge] \$* FORGE_EMAIL=\${FORGE_EMAIL:+set} FORGE_API_TOKEN=\${FORGE_API_TOKEN:+set}" >> "$T/calls.log"
case "\$1" in
  install) [[ "\$2" != list || -f "$T/forge-uninstalled" ]] || echo "| inst-1 | development | your-site-sandbox.atlassian.net | Jira |" ;;
  uninstall) touch "$T/forge-uninstalled" ;;
esac
exit 0
STUB
printf '#!/usr/bin/env bash\necho v22.22.3\n' > "$T/node-old/node"
printf '#!/usr/bin/env bash\necho v22.23.4\n' > "$T/node-new/node"
chmod +x "$T"/bin/* "$T/node-old/node" "$T/node-new/node"
export PATH="$T/bin:$PATH"

SECRET="s3cr3t-$$-DO-NOT-ECHO-0123456789abcdef0123"
EDGE=https://agents-embed-jira.example.workers.dev
ARI=ari:cloud:ecosystem::app/0123abcd-0000-4000-8000-0123456789ab
cat > "$T/.env" <<ENV
SNOWFLAKE_ACCOUNT=myorg-acct_x
JIRA_AUTH_MODE=external-oauth
JIRA_EDGE_URL=$EDGE
SPCS_BASE=https://svc.snowflakecomputing.app
SPCS_PAT=$SECRET
ALLOWED_ORIGIN=https://abc123.cdn.prod.atlassian-dev.net
JIRA_QUERY_WAREHOUSE=COMPUTE_WH
JIRA_FORGE_APP_ARI=$ARI
JIRA_ALLOWED_INSTALLATIONS=inst-1
JIRA_FORGE_ENVIRONMENTS=DEVELOPMENT,PRODUCTION
FORGE_ENVIRONMENT=development
JIRA_SITE_URL=https://your-site-sandbox.atlassian.net
JIRA_ALLOWED_SITES=your-site-sandbox.atlassian.net
JIRA_USERNAME=bot@example.com
JIRA_API_TOKEN=$SECRET
JIRA_ORGANISATION_ID=0a1b2c3d-0000-4000-8000-000000000000
JIRA_API_KEY=$SECRET
DEFAULT_AGENT_FQN=DB.SCHEMA.AGENT
EDGE_SESSION_SECRET=
JIRA_SHARED_SECRET=
JIRA_OAUTH_KEY_ID=
JIRA_OAUTH_PRIVATE_KEY=
ENV
chmod 600 "$T/.env"
cat > "$T/.env.test" <<ENV
JIRA_E2E_SITE=your-site-sandbox.atlassian.net
JIRA_E2E_PROJECT_PREFIX=SFAGT
JIRA_E2E_JSM_PREFIX=SFJSM
JIRA_USERNAME=bot@example.com
JIRA_API_TOKEN=$SECRET
ENV
export ENV_FILE="$T/.env" E2E_ENV_FILE="$T/.env.test"
leaks() { # name output: fails if the output carries any secret value, generated or not
  local v hit=0
  for v in "$SECRET" $(grep -E '^(EDGE_SESSION_SECRET|JIRA_SHARED_SECRET)=' "$ENV_FILE" | cut -d= -f2-); do
    [[ -n "$v" ]] && grep -qF -- "$v" <<<"$2" && hit=1
  done
  grep -q 'PRIVATE KEY' <<<"$2" && hit=1
  if (( hit )); then echo "FAIL $1 echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   $1 never echoes secrets"; fi
}

# --- set-edge-secrets ---
cp "$ENV_FILE" "$T/.env.gen"; : > "$T/calls.log"
rc=0; out="$(ENV_FILE="$T/.env.gen" bash "$S/set-edge-secrets.sh" --generate-only 2>&1)" || rc=$?
expect_rc "set-edge-secrets --generate-only" 0 "$rc"
check "  generated the issuer key" "$(cat "$T/.env.gen")" '-----BEGIN PRIVATE KEY-----\n'
refute "  pushed nothing" "$(cat "$T/calls.log")" "secret put"
ENV_FILE="$T/.env.gen" leaks "set-edge-secrets --generate-only" "$out"
rc=0; out="$(bash "$S/set-edge-secrets.sh" 2>&1)" || rc=$?
expect_rc "set-edge-secrets pushes" 0 "$rc"
leaks "set-edge-secrets" "$out"
check "  prints the public key" "$out" "BEGIN PUBLIC KEY"
envtxt="$(cat "$ENV_FILE")"
check "  saved a PKCS#8 key on one line" "$(grep '^JIRA_OAUTH_PRIVATE_KEY=' <<<"$envtxt")" '-----BEGIN PRIVATE KEY-----\n'
check "  saved a key id" "$(grep '^JIRA_OAUTH_KEY_ID=' <<<"$envtxt")" "JIRA_OAUTH_KEY_ID=jira-"
ss="$(grep '^JIRA_SHARED_SECRET=' "$ENV_FILE" | cut -d= -f2-)"
(( ${#ss} >= 32 )) && echo "ok   generated JIRA_SHARED_SECRET >= 32 chars" || { echo "FAIL JIRA_SHARED_SECRET too short"; FAILS=$((FAILS+1)); }
[[ "$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")" == 600 ]] && echo "ok   .env stays 0600" || { echo "FAIL .env mode changed"; FAILS=$((FAILS+1)); }
[[ "$(cat "$T/secrets/JIRA_OAUTH_ISSUER")" == "$EDGE" ]] && echo "ok   issuer defaults to JIRA_EDGE_URL" || { echo "FAIL issuer"; FAILS=$((FAILS+1)); }
[[ "$(cat "$T/secrets/JIRA_OAUTH_AUDIENCE")" == https://myorg-acct-x.snowflakecomputing.com ]] && echo "ok   audience derived from SNOWFLAKE_ACCOUNT" || { echo "FAIL audience"; FAILS=$((FAILS+1)); }
[[ "$(cat "$T/secrets/JIRA_OAUTH_ROLE")" == AGENTS_JIRA_USER ]] && echo "ok   role defaults to AGENTS_JIRA_USER" || { echo "FAIL role"; FAILS=$((FAILS+1)); }
for k in SPCS_BASE SPCS_PAT ALLOWED_ORIGIN JIRA_AUTH_MODE EDGE_SESSION_SECRET JIRA_SHARED_SECRET JIRA_FORGE_APP_ARI JIRA_OAUTH_PRIVATE_KEY; do
  [[ -s "$T/secrets/$k" ]] && echo "ok   pushed $k" || { echo "FAIL did not push $k"; FAILS=$((FAILS+1)); }
done
[[ "$(cat "$T/secrets/JIRA_BOT_TRIGGER" 2>/dev/null)" == /snowflake ]] && echo "ok   pushed JIRA_BOT_TRIGGER" || { echo "FAIL JIRA_BOT_TRIGGER"; FAILS=$((FAILS+1)); }
[[ "$(cat "$T/secrets/JIRA_PORTAL_AUTH_MODE" 2>/dev/null)" == off ]] && echo "ok   pushed JIRA_PORTAL_AUTH_MODE" || { echo "FAIL JIRA_PORTAL_AUTH_MODE"; FAILS=$((FAILS+1)); }
refute "  pushes no portal key to the edge" "$(ls "$T/secrets")" "JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY"
refute "  pushes no dev-only secret" "$(ls "$T/secrets")" "JIRA_ALLOW_LOCALHOST_ORIGIN"
refute "  wrangler argv carries no secret" "$(cat "$T/calls.log")" "$SECRET"
kid1="$(grep '^JIRA_OAUTH_KEY_ID=' "$ENV_FILE" | cut -d= -f2-)"
rc=0; bash "$S/set-edge-secrets.sh" >/dev/null 2>&1 || rc=$?
[[ "$(grep '^JIRA_OAUTH_KEY_ID=' "$ENV_FILE" | cut -d= -f2-)" == "$kid1" ]] && echo "ok   a re-run keeps the key" || { echo "FAIL re-run replaced the key"; FAILS=$((FAILS+1)); }
rc=0; out="$(bash "$S/set-edge-secrets.sh" --print-public-key 2>&1)" || rc=$?
expect_rc "--print-public-key" 0 "$rc"; leaks "--print-public-key" "$out"
cp "$ENV_FILE" "$T/.env.keep"
rc=0; out="$(bash "$S/set-edge-secrets.sh" --rotate-key 2>&1)" || rc=$?
expect_rc "--rotate-key" 0 "$rc"; leaks "--rotate-key" "$out"
[[ "$(grep '^JIRA_OAUTH_PREVIOUS_KEY_ID=' "$ENV_FILE" | cut -d= -f2-)" == "$kid1" ]] && echo "ok   rotation keeps the old key as previous" || { echo "FAIL rotation previous id"; FAILS=$((FAILS+1)); }
rc=0; bash "$S/set-edge-secrets.sh" --rotate-key >/dev/null 2>&1 || rc=$?
expect_rc "a second --rotate-key refuses" 1 "$rc"
rc=0; out="$(bash "$S/create-oauth-integration.sh" --update 2>&1)" || rc=$?
expect_rc "create-oauth-integration --update dry run" 0 "$rc"
check "  sets the previous key as _2" "$out" "EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 = '"
leaks "create-oauth-integration --update" "$out"
rc=0; bash "$S/set-edge-secrets.sh" --drop-previous-key >/dev/null 2>&1 || rc=$?
[[ -z "$(grep '^JIRA_OAUTH_PREVIOUS_PRIVATE_KEY=' "$ENV_FILE" | cut -d= -f2-)" ]] && echo "ok   --drop-previous-key clears it" || { echo "FAIL drop previous"; FAILS=$((FAILS+1)); }
cp "$T/.env.keep" "$ENV_FILE"
for bad in JIRA_ALLOW_LOCALHOST_ORIGIN=1 JIRA_ALLOW_TEST_FIT_ISSUER=1 JIRA_AUTH_MODE=local-pat; do
  { grep -v "^${bad%%=*}=" "$T/.env.keep"; echo "$bad"; } > "$T/.env.bad"; chmod 600 "$T/.env.bad"
  rc=0; ENV_FILE="$T/.env.bad" bash "$S/set-edge-secrets.sh" >/dev/null 2>&1 || rc=$?
  expect_rc "set-edge-secrets refuses $bad" 1 "$rc"
done
rc=0; bash "$S/set-edge-secrets.sh" --bogus >/dev/null 2>&1 || rc=$?
expect_rc "set-edge-secrets rejects an unknown flag" 1 "$rc"
: > "$T/calls.log"
bash "$S/set-edge-secrets.sh" --privatelink >/dev/null 2>&1 || true
check "set-edge-secrets --privatelink targets the privatelink env" "$(cat "$T/calls.log")" "--env privatelink"

# --- create-oauth-integration ---
rc=0; out="$(bash "$S/create-oauth-integration.sh" 2>&1)" || rc=$?
expect_rc "create-oauth-integration dry run" 0 "$rc"
check "  issuer is the edge" "$out" "EXTERNAL_OAUTH_ISSUER = '$EDGE'"
check "  audience is the account URL" "$out" "EXTERNAL_OAUTH_AUDIENCE_LIST = ('https://myorg-acct-x.snowflakecomputing.com')"
check "  allowed role" "$out" "EXTERNAL_OAUTH_ALLOWED_ROLES_LIST = ('AGENTS_JIRA_USER')"
refute "  no placeholder" "$out" "REPLACE_WITH_"
leaks "create-oauth-integration" "$out"
rc=0; out="$(bash "$S/create-oauth-integration.sh" --apply 2>&1)" || rc=$?
expect_rc "create-oauth-integration --apply (stubbed snow)" 0 "$rc"

# --- validate-env ---
rc=0; out="$(bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env passes the fake env" 0 "$rc"; leaks "validate-env" "$out"
: > "$T/calls.log"; : > "$T/stdin.log"
rc=0; out="$(bash "$S/validate-env.sh" --live 2>&1)" || rc=$?
check "validate-env --live checks the org workspaces" "$out" "belongs to the org (jira-software)"
check "  warns when jira-servicedesk is missing" "$out" "no jira-servicedesk workspace"
check "  calls the admin API" "$(cat "$T/calls.log")" "https://api.atlassian.com/admin/v2/orgs/0a1b2c3d-0000-4000-8000-000000000000/workspaces"
refute "  the API key is not in curl argv" "$(cat "$T/calls.log")" "$SECRET"
check "  the API key goes to curl on stdin" "$(cat "$T/stdin.log")" "Authorization: Bearer $SECRET"
leaks "validate-env --live" "$out"
sed 's/^ALLOWED_ORIGIN=.*/ALLOWED_ORIGIN=http:\/\/x.example/' "$ENV_FILE" > "$T/.env.bad"
rc=0; ENV_FILE="$T/.env.bad" bash "$S/validate-env.sh" >/dev/null 2>&1 || rc=$?
expect_rc "validate-env fails a non-https ALLOWED_ORIGIN" 1 "$rc"

# --- fill-secrets ---
rc=0; out="$(bash "$S/fill-secrets.sh" 2>&1)" || rc=$?
expect_rc "fill-secrets dry run" 0 "$rc"; check "  lists keys" "$out" "set   JIRA_SHARED_SECRET"
check "  writes unused secrets empty" "$out" "empty SNOWFLAKE_PAT"
rc=0; out2="$(bash "$S/fill-secrets.sh" --apply 2>&1)" || rc=$?
expect_rc "fill-secrets --apply (stubbed snow)" 0 "$rc"; leaks "fill-secrets" "$out$out2"
sed 's/^JIRA_SHARED_SECRET=.*/JIRA_SHARED_SECRET=short/' "$ENV_FILE" > "$T/.env.bad"
rc=0; ENV_FILE="$T/.env.bad" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses a short JIRA_SHARED_SECRET" 1 "$rc"
{ sed 's/^JIRA_AUTH_MODE=.*/JIRA_AUTH_MODE=keypair-service/' "$ENV_FILE"; echo "SNOWFLAKE_USER=SVC"; echo "SNOWFLAKE_PRIVATE_KEY_FILE=$T/missing.p8"; } > "$T/.env.bad"
rc=0; ENV_FILE="$T/.env.bad" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses keypair-service without a key file" 1 "$rc"

# --- deploy-spcs ---
rc=0; out="$(SNOW_SERVICES='[{"name":"AGENTS_JIRA"}]' bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create refuses an existing service" 1 "$rc"; check "  says it exists" "$out" "already exists"
rc=0; out="$(bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs refuses a missing service without --create" 1 "$rc"; check "  points to --create" "$out" "deploy-spcs.sh --create"
rm -f "$T"/snow-*.sql
{ grep -v '^JIRA_PORTAL' "$ENV_FILE"; echo JIRA_PORTAL_AUTH_MODE=keypair-service; echo JIRA_PORTAL_SNOWFLAKE_USER=AGENTS_JIRA_PORTAL_SVC; echo JIRA_PORTAL_AGENT_FQN=DB.SCHEMA.PORTAL; echo JIRA_BOT_TRIGGER=/snowflake; echo JIRA_BOT_WRITEBACK_KINDS=addComment; } > "$T/.env.portal"
rc=0; out="$(ENV_FILE="$T/.env.portal" SKIP_SMOKE=1 bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create renders and creates (stubbed)" 0 "$rc"
created="$(cat "$T"/snow-*.sql 2>/dev/null || true)"
check "  CREATE SERVICE" "$created" "CREATE SERVICE AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA"
check "  QUERY_WAREHOUSE" "$created" "QUERY_WAREHOUSE = COMPUTE_WH"
check "  grants the warehouse to SYSADMIN" "$created" "GRANT USAGE ON WAREHOUSE COMPUTE_WH TO ROLE SYSADMIN"
check "  endpoint grant" "$created" "GRANT SERVICE ROLE AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_JIRA_USER"
check "  account rendered" "$created" 'SNOWFLAKE_ACCOUNT: "myorg-acct_x"'
check "  portal rendered" "$created" 'JIRA_PORTAL_AGENT_FQN: "DB.SCHEMA.PORTAL"'
check "  bot trigger rendered" "$created" 'JIRA_BOT_TRIGGER: "/snowflake"'
check "  bot kinds rendered" "$created" 'JIRA_BOT_WRITEBACK_KINDS: "addComment"'
{ grep -v '^JIRA_BOT_WRITEBACK_KINDS=' "$T/.env.portal"; echo "JIRA_BOT_WRITEBACK_KINDS=addComment,dropTable"; } > "$T/.env.badkind"
rc=0; out="$(ENV_FILE="$T/.env.badkind" SKIP_SMOKE=1 bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create refuses an unknown bot kind" 1 "$rc"; check "  names it" "$out" "dropTable"
refute "  no placeholder left" "$created" "<your-account>"
refute "  no credential in the spec" "$created" "$SECRET"

# --- mint-svc-pat ---
rc=0; out="$(bash "$S/mint-svc-pat.sh" 2>&1)" || rc=$?
expect_rc "mint-svc-pat refuses while SPCS_PAT is set" 1 "$rc"; check "  says --replace" "$out" "--replace"
rc=0; out="$(bash "$S/mint-svc-pat.sh" --replace 2>&1)" || rc=$?
expect_rc "mint-svc-pat --replace plans only" 0 "$rc"; check "  plan names the PAT" "$out" "AGENTS_JIRA_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_JIRA_USER'"

# --- deploy-edge ---
: > "$T/calls.log"
rc=0; bash "$S/deploy-edge.sh" >/dev/null 2>&1 || rc=$?
expect_rc "deploy-edge public" 0 "$rc"; check "  wrangler deploy --name" "$(cat "$T/calls.log")" "wrangler deploy --name agents-embed-jira"
{ cat "$ENV_FILE"; echo "SPCS_VPC_SERVICE_ID=vpc-0123"; } > "$T/.env.pl"
rc=0; ENV_FILE="$T/.env.pl" bash "$S/deploy-edge.sh" --privatelink >/dev/null 2>&1 || rc=$?
expect_rc "deploy-edge privatelink" 0 "$rc"
check "  rendered the VPC service id" "$(cat "$T/rendered.json" 2>/dev/null || true)" '"service_id": "vpc-0123"'
[[ ! -e "$ROOT/packages/jira-edge/wrangler.deploy.tmp.json" ]] && echo "ok   temp wrangler config removed" || { echo "FAIL temp wrangler config left behind"; FAILS=$((FAILS+1)); }
rc=0; bash "$S/deploy-edge.sh" --privatelink >/dev/null 2>&1 || rc=$?
expect_rc "deploy-edge privatelink needs SPCS_VPC_SERVICE_ID" 1 "$rc"

# --- deploy-forge (temp FORGE_DIR and SPA dist; the real apps/jira/forge is never written) ---
F="$T/forge"; mkdir -p "$F" "$T/spa/dist/assets"
cp "$ROOT/apps/jira/forge/manifest.template.yml" "$ROOT/apps/jira/forge/icon.svg" "$F/"
printf '<!doctype html><script src="./assets/a.js"></script>' > "$T/spa/dist/index.html"
printf 'const e="%s";' "$EDGE" > "$T/spa/dist/assets/a.js"
real_before="$(ls -A "$ROOT/apps/jira/forge")"
export FORGE_DIR="$F" SPA_DIR="$T/spa"
rc=0; out="$(PATH="$T/node-old:$PATH" bash "$S/deploy-forge.sh" --no-build 2>&1)" || rc=$?
expect_rc "deploy-forge refuses an old Node" 1 "$rc"; check "  names the minimum" "$out" "older than 22.23.4"
: > "$T/calls.log"
rc=0; out="$(PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build 2>&1)" || rc=$?
expect_rc "deploy-forge renders and lints" 0 "$rc"; leaks "deploy-forge" "$out"
man="$(cat "$F/manifest.yml" 2>/dev/null || true)"
check "  manifest app id" "$man" "id: ari:cloud:ecosystem::app/0123abcd-0000-4000-8000-0123456789ab"
check "  manifest remote" "$man" "baseUrl: https://agents-embed-jira.example.workers.dev"
refute "  no placeholder" "$man" "REPLACE_"
[[ -f "$F/static/chat/index.html" && -f "$F/static/chat/icon.svg" ]] && echo "ok   static/chat has the SPA and the icon" || { echo "FAIL static/chat"; FAILS=$((FAILS+1)); }
check "  forge lint ran" "$(cat "$T/calls.log")" "[stub forge] lint"
refute "  no deploy without --deploy" "$(cat "$T/calls.log")" "[stub forge] deploy"
refute "  no install without --install" "$(cat "$T/calls.log")" "[stub forge] install"
check "  FORGE_EMAIL from JIRA_USERNAME" "$(cat "$T/calls.log")" "FORGE_EMAIL=set FORGE_API_TOKEN=set"
rc=0; out="$(PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --install --site other-site.atlassian.net 2>&1)" || rc=$?
expect_rc "deploy-forge refuses a site outside JIRA_ALLOWED_SITES" 1 "$rc"; check "  says so" "$out" "not listed in JIRA_ALLOWED_SITES"
: > "$T/calls.log"
rc=0; out="$(PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --deploy --install 2>&1)" || rc=$?
expect_rc "deploy-forge --deploy --install (stubbed forge)" 0 "$rc"
check "  forge deploy -e development" "$(cat "$T/calls.log")" "[stub forge] deploy -e development --non-interactive"
check "  forge install on the allowed site" "$(cat "$T/calls.log")" "[stub forge] install --site your-site-sandbox.atlassian.net --product jira -e development"
refute "  forge argv carries no token" "$(cat "$T/calls.log")" "$SECRET"
[[ "$(ls -A "$ROOT/apps/jira/forge")" == "$real_before" ]] && echo "ok   apps/jira/forge untouched" || { echo "FAIL deploy-forge wrote into apps/jira/forge"; FAILS=$((FAILS+1)); }

# --- teardown ---
rc=0; bash "$S/teardown.sh" down >/dev/null 2>&1 || rc=$?
expect_rc "teardown down refuses without --yes" 1 "$rc"
sed 's/^JIRA_E2E_SITE=.*/JIRA_E2E_SITE=your-site.atlassian.net/' "$E2E_ENV_FILE" > "$T/.env.test.prod"
rc=0; out="$(E2E_ENV_FILE="$T/.env.test.prod" bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown refuses a non-sandbox site" 1 "$rc"; check "  says sandbox" "$out" "sandbox"
sed 's/^JIRA_E2E_PROJECT_PREFIX=.*/JIRA_E2E_PROJECT_PREFIX=SAM/' "$E2E_ENV_FILE" > "$T/.env.test.sam"
rc=0; out="$(E2E_ENV_FILE="$T/.env.test.sam" bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown refuses a prefix other than SFAGT/SFJSM" 1 "$rc"
sed 's/^JIRA_E2E_PROJECT_PREFIX=.*/JIRA_E2E_PROJECT_PREFIX=SFJSM/' "$E2E_ENV_FILE" > "$T/.env.test.swap"
rc=0; out="$(E2E_ENV_FILE="$T/.env.test.swap" bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown refuses SFJSM as the sandbox prefix" 1 "$rc"
{ cat "$E2E_ENV_FILE"; echo 'JIRA_E2E_JSM_SITE=your-site.atlassian.net'; } > "$T/.env.test.jsm"
rc=0; out="$(E2E_ENV_FILE="$T/.env.test.jsm" bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown plan with a separate JSM site" 0 "$rc"
check "  plans SFJSM projects on the JSM site" "$out" "on your-site.atlassian.net"
refute "  never SFAGT on the JSM site" "$out" "Jira project SFAGT1 on your-site.atlassian.net"
rc=0; out="$(bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown plan" 0 "$rc"
check "  plans SFAGT1" "$out" "Jira project SFAGT1"
check "  plans SFJSMX" "$out" "Jira project SFJSMX"
refute "  never SAM1" "$out" "project SAM1"
refute "  never SMS" "$out" "project SMS"
refute "  never OTHER1" "$out" "project OTHER1"
check "  plans the Forge uninstall" "$out" "forge uninstall --site your-site-sandbox.atlassian.net --product jira -e development"
leaks "teardown plan" "$out"
: > "$T/calls.log"
rc=0; out="$(bash "$S/teardown.sh" down --yes 2>&1)" || rc=$?
expect_rc "teardown down --yes then verify (stubbed)" 0 "$rc"
deleted="$(sort -u "$T/deleted" | tr '\n' ' ')"
[[ "$deleted" == "SFAGT1 SFAGTX SFJSMX " ]] && echo "ok   deleted exactly SFAGT1 SFAGTX SFJSMX" || { echo "FAIL deleted: $deleted"; FAILS=$((FAILS+1)); }
check "  DELETE uses enableUndo" "$(cat "$T/calls.log")" "enableUndo=true"
check "  forge uninstall ran" "$(cat "$T/calls.log")" "[stub forge] uninstall --site your-site-sandbox.atlassian.net"
refute "  curl argv carries no token" "$(cat "$T/calls.log")" "$SECRET"
unset FORGE_DIR SPA_DIR

# --- sync-env ---
A="$T/app"; mkdir -p "$A"
cat > "$T/root.env" <<ENV
JIRA_INSTANCE=https://your-site-sandbox.atlassian.net/jira/your-work
JIRA_USERNAME=bot@example.com
JIRA_API_TOKEN=$SECRET
JIRA_API_KEY=$SECRET
JIRA_ORGANISATION_ID=0a1b2c3d
JIRA_PASSWORD=$SECRET
OTHER_KEY=$SECRET
ENV
rc=0; out="$(ROOT_ENV="$T/root.env" APP_DIR="$A" bash "$S/sync-env.sh" 2>&1)" || rc=$?
expect_rc "sync-env" 0 "$rc"; leaks "sync-env" "$out"
appenv="$(cat "$A/.env" 2>/dev/null || true)"
check "  copies JIRA_API_KEY" "$appenv" "JIRA_API_KEY=$SECRET"
check "  derives JIRA_SITE_URL" "$appenv" "JIRA_SITE_URL=https://your-site-sandbox.atlassian.net"
refute "  copies only JIRA_* keys" "$appenv" "OTHER_KEY"
check "  fills .env.test prefixes" "$(cat "$A/.env.test" 2>/dev/null || true)" "JIRA_E2E_PROJECT_PREFIX=SFAGT"
[[ "$(stat -f '%Lp' "$A/.env" 2>/dev/null || stat -c '%a' "$A/.env")" == 600 ]] && echo "ok   sync-env writes 0600" || { echo "FAIL sync-env mode"; FAILS=$((FAILS+1)); }

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
