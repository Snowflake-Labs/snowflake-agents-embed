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
check "mint-svc-pat sources the shared minter" "$(cat "$S/mint-svc-pat.sh")" 'source "$ROOT/scripts/lib/pat.sh"'
check "the shared minter restricts the role" "$(cat "$ROOT/scripts/lib/pat.sh")" "ROLE_RESTRICTION = '\${ROLE}'"
check "mint-svc-pat role is AGENTS_JIRA_USER" "$(cat "$S/mint-svc-pat.sh")" 'ROLE="AGENTS_JIRA_USER"'
check "mint-svc-pat keeps the PAT name" "$(cat "$S/mint-svc-pat.sh")" 'PAT_NAME="AGENTS_JIRA_INGRESS_PAT"'
check "set-svc-network-policy sources the shared policy lib" "$(cat "$S/set-svc-network-policy.sh")" 'source "$ROOT/scripts/lib/svc-policy.sh"'
check "set-svc-network-policy defaults to the service user" "$(cat "$S/set-svc-network-policy.sh")" 'DEFAULT_USER="AGENTS_JIRA_SVC"'
refute "jira.sh has no private env_set" "$(cat "$S/lib/jira.sh")" "env_set() {"
for f in "$S"/*.sh; do refute "$(basename "$f") writes .env only via env_set" "$(cat "$f")" '>> "$ENV_FILE"'; done
refute "no raw snow sql left in the scripts" "$(grep -h 'snow sql' "$S"/*.sh | grep -v '^ *#' || true)" "snow sql"
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
check "deploy-spcs passes CONN to the smoke test" "$(cat "$S/deploy-spcs.sh")" 'CONN="$CONN" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash'
for f in "$S"/*.sh "$S"/lib/*.sh; do
  if bash -n "$f"; then echo "ok   syntax ${f#"$S"/}"; else echo "FAIL syntax ${f#"$S"/}"; FAILS=$((FAILS+1)); fi
done
if node --check "$ROOT/apps/jira/e2e/find-customui-origin.mjs" 2>/dev/null; then echo "ok   syntax find-customui-origin.mjs"; else echo "FAIL syntax find-customui-origin.mjs"; FAILS=$((FAILS+1)); fi
origin_js="$(cat "$ROOT/apps/jira/e2e/find-customui-origin.mjs")"
check "find-customui-origin uses the saved e2e session" "$origin_js" "'.auth/jira.json'"
refute "find-customui-origin never prints cookies" "$origin_js" "cookies()"
for f in deploy-spcs deploy-edge deploy-forge set-edge-secrets create-oauth-integration fill-secrets mint-svc-pat sync-env teardown grant-agent set-svc-network-policy; do
  check "$f.sh uses set -euo pipefail" "$(cat "$S/$f.sh")" "set -euo pipefail"
done

# --- stubs ---
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/secrets" "$T/node-old" "$T/node-new" "$T/sf"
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
  "GET https://www.cloudflare.com/ips-v4") printf '173.245.48.0/20\n103.21.244.0/22\n'; exit 0 ;;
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
# Stateful objects for teardown: $T/sf/role_<NAME>, $T/sf/np_<NAME> exist until dropped; $T/sf/attached lists the users
# a network policy is still attached to, $T/sf/user_policy_<USER> each user's own policy.
sf="$T/sf"; mkdir -p "$sf"
case "$q" in
  "SHOW ROLES LIKE "*) r="${q#*\'}"; r="${r%\'*}"; if [[ -f "$sf/role_$r" ]]; then echo "[{\"name\":\"$r\"}]"; else echo '[]'; fi; exit 0 ;;
  "DROP ROLE IF EXISTS "*) rm -f "$sf/role_${q##* }"; exit 0 ;;
  "SHOW NETWORK POLICIES"*) printf '['; for p in "$sf"/np_*; do [[ -e "$p" ]] && printf '{"name":"%s"},' "${p##*/np_}"; done; echo '{}]'; exit 0 ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(head -1 "$sf/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then
      printf '001492 (42601): Network policy %s cannot be dropped because it is attached to USER with name %s.\n' "${q##* }" "$u" >&2
      exit 1
    fi
    rm -f "$sf/np_${q##* }"; exit 0 ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    u="${q##* }"; v="$(cat "$sf/user_policy_$u" 2>/dev/null || true)"
    if [[ -n "$v" ]]; then echo "[{\"level\":\"USER\",\"value\":\"$v\"}]"; else echo '[{"level":"","value":""}]'; fi; exit 0 ;;
  "ALTER USER "*" UNSET NETWORK_POLICY")
    u="${q#ALTER USER }"; u="${u%% *}"; { grep -vx "$u" "$sf/attached" || true; } > "$sf/a.tmp"; mv "$sf/a.tmp" "$sf/attached"; exit 0 ;;
  "SHOW GRANTS TO ROLE "*) echo "${SNOW_GRANTS:-[]}"; exit 0 ;;
  "DESCRIBE NETWORK POLICY "*) echo "${SNOW_POLICY_DESC:-[]}"; exit 0 ;;
  "DESC USER "*) echo "${SNOW_USER_DESC:-[]}"; exit 0 ;;
  "DESCRIBE SERVICE "*) echo "${SNOW_SERVICE_DESC:-[]}"; exit 0 ;;
  "SHOW ENDPOINTS"*)
    if [[ -n "${SNOW_ENDPOINTS+x}" ]]; then echo "$SNOW_ENDPOINTS"
    else echo '[{"name":"edge","ingress_url":"abc123-myorg-acct-x.snowflakecomputing.app"}]'; fi
    exit 0 ;;
esac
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
  install)
    if [[ "\$2" == list ]]; then
      [[ -z "\${FORGE_LIST_FAIL:-}" ]] || exit 1
      [[ -f "$T/forge-uninstalled" ]] || echo "| 4f7fbb43-0000-4000-8000-0123456789ab | development | your-site-sandbox.atlassian.net | Jira |"
    fi ;;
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
check "  Snowflake: account matches" "$out" "snow connection is account ACCT_X"
check "  Snowflake: agent grant missing is a failure" "$out" "FAIL  AGENTS_JIRA_USER has no USAGE on agent DB.SCHEMA.AGENT"
check "  Snowflake: no PAT-user policy is a failure" "$out" "FAIL  AGENTS_JIRA_SVC has no user-level network policy"
printf 'AGENTS_JIRA_INGRESS_POLICY' > "$T/sf/user_policy_AGENTS_JIRA_SVC"
rc=0; out="$(SNOW_GRANTS='[{"privilege":"USAGE","granted_on":"AGENT","name":"DB.SCHEMA.AGENT"},{"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA.ALL_ENDPOINTS_USAGE"}]' \
  SNOW_POLICY_DESC='[{"name":"ALLOWED_IP_LIST","value":"153.45.19.0/24"}]' bash "$S/validate-env.sh" --live -c myconn 2>&1)" || rc=$?
check "  Snowflake: agent grant" "$out" "ok    AGENTS_JIRA_USER has USAGE on agent DB.SCHEMA.AGENT"
check "  Snowflake: endpoint role" "$out" "ok    AGENTS_JIRA_USER holds a service role on AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA"
check "  Snowflake: no secret grants" "$out" "ok    AGENTS_JIRA_USER holds no secret grants"
check "  Snowflake: the PAT user's policy" "$out" "ok    AGENTS_JIRA_SVC uses network policy AGENTS_JIRA_INGRESS_POLICY"
check "  -c picks the connection" "$(cat "$T/calls.log")" "[stub snow] sql -c myconn"
rc=0; out="$(SNOW_GRANTS='[{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_JIRA_APP_DB.CONFIG.JIRA_SHARED_SECRET"}]' bash "$S/validate-env.sh" --live 2>&1)" || rc=$?
expect_rc "validate-env --live fails a READ on a secret" 1 "$rc"; check "  names it" "$out" "holds grants on secret(s)"
rm -f "$T/sf/user_policy_AGENTS_JIRA_SVC"
sed 's/^ALLOWED_ORIGIN=.*/ALLOWED_ORIGIN=http:\/\/x.example/' "$ENV_FILE" > "$T/.env.bad"
rc=0; ENV_FILE="$T/.env.bad" bash "$S/validate-env.sh" >/dev/null 2>&1 || rc=$?
expect_rc "validate-env fails a non-https ALLOWED_ORIGIN" 1 "$rc"

# --- fill-secrets ---
rc=0; out="$(bash "$S/fill-secrets.sh" 2>&1)" || rc=$?
expect_rc "fill-secrets dry run" 0 "$rc"; check "  lists keys" "$out" "set   JIRA_SHARED_SECRET"
check "  writes unused secrets empty" "$out" "empty SNOWFLAKE_PAT"
rc=0; out2="$(bash "$S/fill-secrets.sh" --apply 2>&1)" || rc=$?
expect_rc "fill-secrets --apply (stubbed snow)" 0 "$rc"; leaks "fill-secrets" "$out$out2"
{ cat "$ENV_FILE"; echo "SNOWFLAKE_CONNECTION=fromenv"; } > "$T/.env.conn"; chmod 600 "$T/.env.conn"; : > "$T/calls.log"
rc=0; ENV_FILE="$T/.env.conn" bash "$S/fill-secrets.sh" --apply >/dev/null 2>&1 || rc=$?
check "fill-secrets uses SNOWFLAKE_CONNECTION from .env" "$(cat "$T/calls.log")" "[stub snow] sql -c fromenv --enable-templating none --silent -f"
: > "$T/calls.log"
rc=0; ENV_FILE="$T/.env.conn" bash "$S/fill-secrets.sh" --apply -c flagconn >/dev/null 2>&1 || rc=$?
check "  -c wins over SNOWFLAKE_CONNECTION" "$(cat "$T/calls.log")" "[stub snow] sql -c flagconn"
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
rc=0; out="$(ENV_FILE="$T/.env.portal" SKIP_SMOKE=1 bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
refute "deploy-spcs --create replaces a stale SPCS_BASE" "$(grep '^SPCS_BASE=' "$T/.env.portal")" "SPCS_BASE=https://svc.snowflakecomputing.app"
rc=0; out="$(ENV_FILE="$T/.env.portal" SKIP_SMOKE=1 bash "$S/deploy-spcs.sh" --create --no-build --skip-validate --update-env 2>&1)" || rc=$?
expect_rc "deploy-spcs --create --update-env" 0 "$rc"
check "  --update-env replaces SPCS_BASE" "$(grep '^SPCS_BASE=' "$T/.env.portal")" "SPCS_BASE=https://abc123-myorg-acct-x.snowflakecomputing.app"
# A first install: no SPCS_BASE, PAT or Custom UI origin yet, and no edge. Validation only warns; the smoke test is skipped.
grep -vE '^(SPCS_BASE|SPCS_PAT|ALLOWED_ORIGIN)=' "$ENV_FILE" > "$T/.env.first"; chmod 600 "$T/.env.first"
rc=0; out="$(ENV_FILE="$T/.env.first" bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env fails without SPCS_BASE, SPCS_PAT, ALLOWED_ORIGIN" 1 "$rc"
rc=0; out="$(ENV_FILE="$T/.env.first" VALIDATE_FOR=spcs-create bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env VALIDATE_FOR=spcs-create only warns" 0 "$rc"; check "  warns about SPCS_BASE" "$out" "warn  SPCS_BASE is unset"
touch "$T/worker-deleted"; : > "$T/calls.log"
rc=0; out="$(ENV_FILE="$T/.env.first" SMOKE_WAIT_S=3 bash "$S/deploy-spcs.sh" --create --no-build 2>&1)" || rc=$?
expect_rc "deploy-spcs --create validates a first-install env" 0 "$rc"
check "  saves the ingress URL as SPCS_BASE" "$(grep '^SPCS_BASE=' "$T/.env.first")" "SPCS_BASE=https://abc123-myorg-acct-x.snowflakecomputing.app"
check "  skips the smoke test before the edge exists" "$out" "smoke test skipped: the edge is not deployed yet"
refute "  ran no smoke probe" "$(cat "$T/calls.log")" "Origin: https://evil.example"
[[ "$(stat -f '%Lp' "$T/.env.first" 2>/dev/null || stat -c '%a' "$T/.env.first")" == 600 ]] && echo "ok   SPCS_BASE write keeps 0600" || { echo "FAIL .env.first mode"; FAILS=$((FAILS+1)); }
grep -v '^JIRA_EDGE_URL=' "$T/.env.first" > "$T/.env.noedge"; chmod 600 "$T/.env.noedge"
rc=0; out="$(ENV_FILE="$T/.env.noedge" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
check "deploy-spcs skips the smoke test without JIRA_EDGE_URL" "$out" "smoke test skipped: JIRA_EDGE_URL is unset"
rm -f "$T/worker-deleted"; : > "$T/calls.log"
rc=0; out="$(ENV_FILE="$T/.env.first" SMOKE_WAIT_S=3 bash "$S/deploy-spcs.sh" --create --no-build -c myconn 2>&1)" || rc=$?
check "deploy-spcs runs the smoke test once the Worker exists" "$out" "Smoke test"
check "  the smoke test uses the -c connection" "$(cat "$T/calls.log")" "[stub snow] sql -c myconn --enable-templating none -q SELECT SYSTEM\$GET_SERVICE_STATUS"
rc=0; out="$(ENV_FILE="$T/.env.first" SNOW_ENDPOINTS='[]' INGRESS_TIMEOUT_SECS=0 SKIP_SMOKE=1 bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
check "deploy-spcs warns when the ingress is not ready" "$out" "ingress URL not ready yet"

# The roll re-applies JIRA_AUTH_MODE from .env; keypair-service also needs the two env lines only --create adds.
live_spec() { python3 -c 'import json,sys; print(json.dumps([{"spec": sys.argv[1]}]))' "spec:
  containers:
    - name: jira-server
      image: \"/agents_jira_app_db/public/image_repo/agents-jira-app@sha256:$(printf '%064d' 0)\"
      env:
$1        JIRA_AUTH_MODE: pat
        JIRA_BOT_TRIGGER: /snowflake
        JIRA_BOT_WRITEBACK_KINDS: addComment
        JIRA_PORTAL_AUTH_MODE: \"off\"
"; }
{ grep -vE '^(JIRA_AUTH_MODE|JIRA_PORTAL_[A-Z_]+)=' "$ENV_FILE"; echo JIRA_AUTH_MODE=keypair-service; echo SNOWFLAKE_USER=AGENTS_JIRA_E2E_KP; } > "$T/.env.kp"
rm -f "$T"/snow-*.sql
rc=0; out="$(ENV_FILE="$T/.env.kp" SNOW_SERVICES='[{"name":"AGENTS_JIRA"}]' SNOW_SERVICE_DESC="$(live_spec '')" SKIP_SMOKE=1 \
  bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs refuses to roll a pat service onto keypair-service" 1 "$rc"
check "  says to recreate it" "$out" "live spec has no JIRA_ALLOW_KEYPAIR"
refute "  no ALTER SERVICE" "$(cat "$T"/snow-*.sql 2>/dev/null || true)" "ALTER SERVICE"
rc=0; out="$(ENV_FILE="$T/.env.kp" SNOW_SERVICES='[{"name":"AGENTS_JIRA"}]' \
  SNOW_SERVICE_DESC="$(live_spec '        JIRA_ALLOW_KEYPAIR: \"1\"
        SNOWFLAKE_USER: AGENTS_JIRA_E2E_KP
')" SKIP_SMOKE=1 bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs rolls a keypair-service service" 0 "$rc"
check "  re-applies JIRA_AUTH_MODE" "$(cat "$T"/snow-*.sql 2>/dev/null || true)" 'JIRA_AUTH_MODE: "keypair-service"'

# --- mint-svc-pat ---
rc=0; out="$(bash "$S/mint-svc-pat.sh" 2>&1)" || rc=$?
expect_rc "mint-svc-pat refuses while SPCS_PAT is set" 1 "$rc"; check "  says --replace" "$out" "--replace"
rc=0; out="$(bash "$S/mint-svc-pat.sh" --replace 2>&1)" || rc=$?
expect_rc "mint-svc-pat --replace plans only" 0 "$rc"; check "  plan names the PAT" "$out" "AGENTS_JIRA_INGRESS_PAT ROLE_RESTRICTION = 'AGENTS_JIRA_USER'"
check "  plan targets AGENTS_JIRA_SVC" "$out" "ALTER USER AGENTS_JIRA_SVC ADD PROGRAMMATIC ACCESS TOKEN"
rc=0; out="$(bash "$S/mint-svc-pat.sh" --replace --user ALICE 2>&1)" || rc=$?
expect_rc "mint-svc-pat refuses a user outside AGENTS_JIRA_*" 1 "$rc"
leaks "mint-svc-pat" "$out"

# --- set-svc-network-policy ---
: > "$T/calls.log"
rc=0; out="$(bash "$S/set-svc-network-policy.sh" --nat-cidr 153.45.19.0/24 2>&1)" || rc=$?
expect_rc "set-svc-network-policy dry run" 0 "$rc"
check "  ingress policy on the service user" "$out" "ALTER USER AGENTS_JIRA_SVC SET NETWORK_POLICY = AGENTS_JIRA_INGRESS_POLICY"
check "  Cloudflare ranges" "$out" "'173.245.48.0/20'"
check "  the NAT range" "$out" "'153.45.19.0/24'"
refute "  dry run creates nothing" "$(cat "$T/calls.log")" "CREATE NETWORK POLICY"
rc=0; out="$(bash "$S/set-svc-network-policy.sh" --portal --nat-cidr 153.45.19.0/24 2>&1)" || rc=$?
expect_rc "set-svc-network-policy --portal dry run" 0 "$rc"
check "  portal policy on the portal user" "$out" "ALTER USER AGENTS_JIRA_PORTAL_SVC SET NETWORK_POLICY = AGENTS_JIRA_PORTAL_POLICY"
check "  portal policy is NAT only" "$out" "ALLOWED_IP_LIST = ('153.45.19.0/24')"
refute "  portal policy has no Cloudflare range" "$out" "173.245.48.0/20"
rc=0; bash "$S/set-svc-network-policy.sh" --portal >/dev/null 2>&1 || rc=$?
expect_rc "set-svc-network-policy --portal needs --nat-cidr" 1 "$rc"
: > "$T/calls.log"
rc=0; out="$(bash "$S/set-svc-network-policy.sh" --portal --nat-cidr 153.45.19.0/24 --apply 2>&1)" || rc=$?
expect_rc "set-svc-network-policy --portal --apply (stubbed snow)" 0 "$rc"
check "  creates the portal policy" "$(cat "$T/calls.log")" "CREATE NETWORK POLICY IF NOT EXISTS AGENTS_JIRA_PORTAL_POLICY ALLOWED_IP_LIST = ('153.45.19.0/24')"
rc=0; out="$(bash "$S/set-svc-network-policy.sh" --user ALICE 2>&1)" || rc=$?
expect_rc "set-svc-network-policy refuses a user outside AGENTS_JIRA_*" 1 "$rc"

# --- grant-agent ---
rc=0; out="$(bash "$S/grant-agent.sh" 2>&1)" || rc=$?
expect_rc "grant-agent plan" 0 "$rc"
check "  agent usage to AGENTS_JIRA_USER" "$out" "GRANT USAGE ON AGENT DB.SCHEMA.AGENT TO ROLE AGENTS_JIRA_USER"
check "  schema usage" "$out" "GRANT USAGE ON SCHEMA DB.SCHEMA TO ROLE AGENTS_JIRA_USER"
check "  warehouse from JIRA_QUERY_WAREHOUSE" "$out" "GRANT USAGE ON WAREHOUSE COMPUTE_WH TO ROLE AGENTS_JIRA_USER"
rc=0; out="$(bash "$S/grant-agent.sh" --portal 2>&1)" || rc=$?
expect_rc "grant-agent --portal needs JIRA_PORTAL_AGENT_FQN" 1 "$rc"; check "  names the key" "$out" "JIRA_PORTAL_AGENT_FQN"
{ cat "$ENV_FILE"; echo "JIRA_PORTAL_AGENT_FQN=SUPPORT_DB.AGENTS.PORTAL_AGENT"; } > "$T/.env.grant"; chmod 600 "$T/.env.grant"
rm -f "$T"/snow-*.sql
rc=0; out="$(ENV_FILE="$T/.env.grant" bash "$S/grant-agent.sh" --portal --apply 2>&1)" || rc=$?
expect_rc "grant-agent --portal --apply (stubbed snow)" 0 "$rc"
granted="$(cat "$T"/snow-*.sql 2>/dev/null || true)"
check "  portal agent usage" "$granted" "GRANT USAGE ON AGENT SUPPORT_DB.AGENTS.PORTAL_AGENT TO ROLE AGENTS_JIRA_PORTAL;"
check "  portal warehouse usage" "$granted" "GRANT USAGE ON WAREHOUSE COMPUTE_WH TO ROLE AGENTS_JIRA_PORTAL;"
check "  runs as ACCOUNTADMIN" "$granted" "USE ROLE ACCOUNTADMIN;"
refute "  grants nothing to AGENTS_JIRA_USER" "$granted" "TO ROLE AGENTS_JIRA_USER"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$T/portal.p8" 2>/dev/null
{ cat "$T/.env.grant"; echo "JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE=$T/portal.p8"; } > "$T/.env.key"; chmod 600 "$T/.env.key"
portal_pub="$(openssl pkey -in "$T/portal.p8" -pubout 2>/dev/null | grep -v -- '-----' | tr -d '\n')"
portal_fp="SHA256:$(openssl pkey -in "$T/portal.p8" -pubout -outform DER 2>/dev/null | openssl dgst -sha256 -binary | openssl enc -base64)"
rc=0; out="$(ENV_FILE="$T/.env.key" bash "$S/grant-agent.sh" --portal --register-key 2>&1)" || rc=$?
expect_rc "grant-agent --portal --register-key plan" 0 "$rc"
check "  plan names the portal user and key fingerprint" "$out" "ALTER USER AGENTS_JIRA_PORTAL_SVC SET RSA_PUBLIC_KEY = '<public key ${portal_fp}>'"
refute "  plan never prints the private key" "$out" "PRIVATE KEY"
rm -f "$T"/snow-*.sql
rc=0; out="$(ENV_FILE="$T/.env.key" bash "$S/grant-agent.sh" --portal --register-key --apply 2>&1)" || rc=$?
expect_rc "grant-agent --portal --register-key --apply (no key yet)" 0 "$rc"
check "  sets the public key" "$(cat "$T"/snow-*.sql 2>/dev/null || true)" "ALTER USER AGENTS_JIRA_PORTAL_SVC SET RSA_PUBLIC_KEY = '${portal_pub}';"
refute "  never writes the private key" "$(cat "$T"/snow-*.sql 2>/dev/null || true)" "PRIVATE KEY"
rm -f "$T"/snow-*.sql
rc=0; out="$(SNOW_USER_DESC="[{\"property\":\"RSA_PUBLIC_KEY_FP\",\"value\":\"${portal_fp}\"}]" ENV_FILE="$T/.env.key" bash "$S/grant-agent.sh" --portal --register-key --apply 2>&1)" || rc=$?
expect_rc "grant-agent --register-key with the same key registered" 0 "$rc"
refute "  does not re-set the key" "$(cat "$T"/snow-*.sql 2>/dev/null || true)" "RSA_PUBLIC_KEY"
rc=0; out="$(SNOW_USER_DESC='[{"property":"RSA_PUBLIC_KEY_FP","value":"SHA256:other"}]' ENV_FILE="$T/.env.key" bash "$S/grant-agent.sh" --portal --register-key --apply 2>&1)" || rc=$?
expect_rc "grant-agent --register-key refuses another registered key" 1 "$rc"; check "  says so" "$out" "has another RSA_PUBLIC_KEY"
rc=0; bash "$S/grant-agent.sh" --register-key >/dev/null 2>&1 || rc=$?
expect_rc "grant-agent --register-key needs --portal" 1 "$rc"
rc=0; bash "$S/grant-agent.sh" --agent 'DB.SCHEMA.X;DROP' >/dev/null 2>&1 || rc=$?
expect_rc "grant-agent rejects a non-identifier agent" 1 "$rc"
sed 's/^SNOWFLAKE_ACCOUNT=.*/SNOWFLAKE_ACCOUNT=myorg-other/' "$ENV_FILE" > "$T/.env.other"
rc=0; ENV_FILE="$T/.env.other" bash "$S/grant-agent.sh" --apply >/dev/null 2>&1 || rc=$?
expect_rc "grant-agent --apply refuses another account" 1 "$rc"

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
check "  prints the installation id to allow" "$out" "JIRA_ALLOWED_INSTALLATIONS=inst-1,4f7fbb43-0000-4000-8000-0123456789ab"
check "  points at the origin helper" "$out" "find-customui-origin.mjs"
check "  forge usage analytics answered first" "$(grep -m1 '\[stub forge\]' "$T/calls.log")" "settings set usage-analytics false"
[[ "$(grep '^JIRA_ALLOWED_INSTALLATIONS=' "$ENV_FILE")" == JIRA_ALLOWED_INSTALLATIONS=inst-1 ]] && echo "ok     without --update-env .env is unchanged" || { echo "FAIL .env changed"; FAILS=$((FAILS+1)); }
cp "$ENV_FILE" "$T/.env.forge"; chmod 600 "$T/.env.forge"
rc=0; out="$(ENV_FILE="$T/.env.forge" PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --install --update-env 2>&1)" || rc=$?
expect_rc "deploy-forge --install --update-env" 0 "$rc"
check "  adds the installation id" "$(grep '^JIRA_ALLOWED_INSTALLATIONS=' "$T/.env.forge")" "JIRA_ALLOWED_INSTALLATIONS=inst-1,4f7fbb43-0000-4000-8000-0123456789ab"
check "  flags the id forge no longer lists" "$out" "still lists inst-1"
rc=0; out="$(ENV_FILE="$T/.env.forge" PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --install --update-env 2>&1)" || rc=$?
check "  a re-run adds nothing" "$out" "already lists 4f7fbb43-0000-4000-8000-0123456789ab"
expect_rc "  one id, once" 1 "$(grep -o '4f7fbb43' "$T/.env.forge" | wc -l | tr -d ' ')"
rc=0; out="$(ENV_FILE="$T/.env.forge" PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --install --update-env --prune-installations 2>&1)" || rc=$?
expect_rc "deploy-forge --update-env --prune-installations" 0 "$rc"
check "  drops the id forge no longer lists" "$(grep '^JIRA_ALLOWED_INSTALLATIONS=' "$T/.env.forge")" "JIRA_ALLOWED_INSTALLATIONS=4f7fbb43-0000-4000-8000-0123456789ab"
check "  says what it dropped" "$out" "dropped inst-1"
refute "  no stale warning once pruned" "$out" "still lists inst-1"
cp "$ENV_FILE" "$T/.env.prune"; chmod 600 "$T/.env.prune"
rc=0; out="$(FORGE_LIST_FAIL=1 ENV_FILE="$T/.env.prune" PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --install --update-env --prune-installations 2>&1)" || rc=$?
check "  a failing forge install list prunes nothing" "$(grep '^JIRA_ALLOWED_INSTALLATIONS=' "$T/.env.prune")" "JIRA_ALLOWED_INSTALLATIONS=inst-1"
rc=0; PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --install --prune-installations >/dev/null 2>&1 || rc=$?
expect_rc "deploy-forge --prune-installations needs --update-env" 1 "$rc"
rc=0; PATH="$T/node-new:$PATH" bash "$S/deploy-forge.sh" --no-build --update-env >/dev/null 2>&1 || rc=$?
expect_rc "deploy-forge --update-env needs --install" 1 "$rc"
leaks "deploy-forge --update-env" "$out"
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
first_forge="$(grep -m1 '\[stub forge\]' "$T/calls.log" || true)"
check "  forge usage analytics answered before any other forge call" "$first_forge" "[stub forge] settings set usage-analytics false"
rm -f "$T/forge-uninstalled"
rc=0; out="$(FORGE_LIST_FAIL=1 bash "$S/teardown.sh" plan --keep-projects --keep-worker --keep-snowflake 2>&1)" || rc=$?
expect_rc "teardown plan with a failing forge install list" 0 "$rc"
check "  reports the installation as unknown" "$out" "unknown  Forge installation on your-site-sandbox.atlassian.net"
refute "  never as missing" "$out" "missing  Forge installation"
rc=0; out="$(FORGE_LIST_FAIL=1 bash "$S/teardown.sh" plan --verify --keep-projects --keep-worker --keep-snowflake 2>&1)" || rc=$?
expect_rc "teardown plan --verify fails on an unknown state" 1 "$rc"; check "  says why" "$out" "unknown state"
: > "$T/calls.log"
rc=0; out="$(FORGE_LIST_FAIL=1 bash "$S/teardown.sh" down --yes --keep-projects --keep-worker --keep-snowflake 2>&1)" || rc=$?
expect_rc "teardown down fails when forge install list fails" 1 "$rc"
refute "  and does not uninstall blind" "$(cat "$T/calls.log")" "[stub forge] uninstall"

# Network policies and role backups (Snowflake layer only).
TD=(--keep-projects --keep-forge --keep-worker)
export TEARDOWN_DIR="$T/td"
sf_reset() { rm -rf "$T/sf"; mkdir -p "$T/sf"; : > "$T/sf/attached"; : > "$T/calls.log"; }
sf_reset; touch "$T/sf/np_AGENTS_JIRA_INGRESS_POLICY" "$T/sf/role_AGENTS_JIRA_USER"
rc=0; out="$(bash "$S/teardown.sh" plan "${TD[@]}" 2>&1)" || rc=$?
check "teardown plan keeps the policies by default" "$out" "kept     network policy AGENTS_JIRA_INGRESS_POLICY"
check "  plans the role grant backup" "$out" "save its grants to"
rc=0; out="$(bash "$S/teardown.sh" down --yes "${TD[@]}" 2>&1)" || rc=$?
expect_rc "teardown down without --drop-ingress-policy" 0 "$rc"
refute "  drops no network policy" "$(cat "$T/calls.log")" "DROP NETWORK POLICY"
[[ -f "$T/sf/np_AGENTS_JIRA_INGRESS_POLICY" ]] && echo "ok     the ingress policy is kept" || { echo "FAIL ingress policy dropped"; FAILS=$((FAILS+1)); }
sf_reset; touch "$T/sf/np_AGENTS_JIRA_INGRESS_POLICY" "$T/sf/np_AGENTS_JIRA_PORTAL_POLICY" "$T/sf/role_AGENTS_JIRA_USER"
echo AGENTS_JIRA_E2E_USER > "$T/sf/attached"; echo AGENTS_JIRA_INGRESS_POLICY > "$T/sf/user_policy_AGENTS_JIRA_E2E_USER"
rc=0; out="$(SNOW_GRANTS='[{"privilege":"USAGE","granted_on":"WAREHOUSE","name":"COMPUTE_WH"},{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_JIRA_APP_DB.CONFIG.X"}]' \
  bash "$S/teardown.sh" down --yes --drop-ingress-policy "${TD[@]}" 2>&1)" || rc=$?
expect_rc "teardown down --drop-ingress-policy" 0 "$rc"
check "  unsets the policy from our e2e user first" "$(cat "$T/calls.log")" "ALTER USER AGENTS_JIRA_E2E_USER UNSET NETWORK_POLICY"
[[ ! -e "$T/sf/np_AGENTS_JIRA_INGRESS_POLICY" && ! -e "$T/sf/np_AGENTS_JIRA_PORTAL_POLICY" ]] && echo "ok     both policies dropped" || { echo "FAIL policies left"; FAILS=$((FAILS+1)); }
backup="$(cat "$T/td/AGENTS_JIRA_USER.sql" 2>/dev/null || true)"
check "  saved the role's grants before the drop" "$backup" "GRANT USAGE ON WAREHOUSE COMPUTE_WH TO ROLE AGENTS_JIRA_USER;"
refute "  the backup holds no secret grant" "$backup" "SECRET"
[[ "$(stat -f '%Lp' "$T/td/AGENTS_JIRA_USER.sql" 2>/dev/null || stat -c '%a' "$T/td/AGENTS_JIRA_USER.sql" 2>/dev/null)" == 600 ]] && echo "ok     the backup is 0600" || { echo "FAIL backup mode"; FAILS=$((FAILS+1)); }
[[ ! -e "$T/sf/role_AGENTS_JIRA_USER" ]] && echo "ok     the role is dropped after the backup" || { echo "FAIL role left"; FAILS=$((FAILS+1)); }
check "  prints the replay command" "$out" "bash scripts/role-grants.sh replay --host jira"
# An e2e user carrying its own, different policy (AGENTS_JIRA_E2E_POLICY) is never touched.
sf_reset; touch "$T/sf/np_AGENTS_JIRA_INGRESS_POLICY"
echo AGENTS_JIRA_E2E_USER > "$T/sf/attached"; echo AGENTS_JIRA_E2E_POLICY > "$T/sf/user_policy_AGENTS_JIRA_E2E_USER"
rc=0; out="$(bash "$S/teardown.sh" down --yes --drop-ingress-policy "${TD[@]}" 2>&1)" || rc=$?
expect_rc "teardown refuses to unset a user's different policy" 1 "$rc"
refute "  keeps AGENTS_JIRA_E2E_POLICY on the e2e user" "$(cat "$T/calls.log")" "UNSET NETWORK_POLICY"
check "  explains it" "$out" "its user-level policy reads \"AGENTS_JIRA_E2E_POLICY\""
sf_reset; touch "$T/sf/np_AGENTS_JIRA_INGRESS_POLICY"; echo ALICE > "$T/sf/attached"; echo AGENTS_JIRA_INGRESS_POLICY > "$T/sf/user_policy_ALICE"
rc=0; out="$(bash "$S/teardown.sh" down --yes --drop-ingress-policy "${TD[@]}" 2>&1)" || rc=$?
expect_rc "teardown refuses a user outside AGENTS_JIRA_*" 1 "$rc"
refute "  never alters ALICE" "$(cat "$T/calls.log")" "ALTER USER ALICE"
sf_reset; unset TEARDOWN_DIR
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
