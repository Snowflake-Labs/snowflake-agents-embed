#!/usr/bin/env bash
# Offline checks: SQL/spec strings plus real script execution against snow/curl/npx stubs. Nothing live.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/slack/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
expect_rc() { # name want got
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi
}

boot="$(cat "$S/bootstrap-dev-spcs.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SLACK_APP_DB.PUBLIC.IMAGE_REPO"
svc="$(cat "$S/create-dev-service.sql")"
check "create-dev-service is SYSADMIN" "$svc" "USE ROLE SYSADMIN"
check "create-dev-service image" "$svc" "/agents_slack_app_db/public/image_repo/agents-slack-app:latest"
check "service_spec image repo" "$(cat "$ROOT/apps/slack/service_spec.yml")" "/public/image_repo/agents-slack-app"
check "ALLOWED_ORIGIN env name" "$svc" "envVarName: ALLOWED_ORIGIN"
for f in validate-env deploy-spcs push-dev-image fill-dev-secrets set-svc-network-policy mint-svc-pat set-edge-secrets \
         deploy-edge sync-env smoke-test create-app create-oauth-integration teardown; do
  if bash -n "$S/$f.sh"; then echo "ok   syntax $f.sh"; else echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); fi
done
check "deploy-edge passes VITE_SLACK_AUTH_MODE" "$(cat "$S/deploy-edge.sh")" 'VITE_SLACK_AUTH_MODE="$AUTH_MODE"'
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name "$WORKER"'
check "set-edge-secrets wrangler --name" "$(cat "$S/set-edge-secrets.sh")" 'wrangler secret put "$key" --name "$WORKER"'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
check "deploy-spcs gates the EXPIRES_AT migration on --migrate-state" "$(cat "$S/deploy-spcs.sh")" 'Re-run with --migrate-state'
check "push-dev-image honours IMAGE_TAG" "$(cat "$S/push-dev-image.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
check "fill-dev-secrets honours SECRET_SCHEMA" "$(cat "$S/fill-dev-secrets.sh")" 'SECRET_SCHEMA:-CONFIG'
check "mint-svc-pat restricts the role" "$(cat "$S/mint-svc-pat.sh")" "ROLE_RESTRICTION = '\${ROLE}'"
check "mint-svc-pat role is AGENTS_SLACK_USER" "$(cat "$S/mint-svc-pat.sh")" 'ROLE="AGENTS_SLACK_USER"'
for f in "$S"/*.sh; do
  check "$(basename "$f") uses set -euo pipefail" "$(cat "$f")" "set -euo pipefail"
done

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
for tool in snow curl wrangler; do
  printf '#!/usr/bin/env bash\necho "[stub %s] $*" >> "%s/calls.log"\nexit 0\n' "$tool" "$TMP" > "$TMP/bin/$tool"
  chmod +x "$TMP/bin/$tool"
done
# npx stub: logs argv, swallows stdin (secret put), and keeps a copy of the rendered deploy config.
cat > "$TMP/bin/npx" <<STUB
#!/usr/bin/env bash
echo "[stub npx] \$*" >> "$TMP/calls.log"
[[ "\$*" == *"secret put"* ]] && cat >/dev/null
if [[ "\$*" == *"wrangler deploy"* && -f wrangler.deploy.tmp.json ]]; then cp wrangler.deploy.tmp.json "$TMP/rendered.json"; fi
exit 0
STUB
chmod +x "$TMP/bin/npx"
KV=0123456789abcdef0123456789abcdef
mkenv() { # file extra-lines... (extra keys win; written first)
  local f="$1"; shift
  { printf '%s\n' "$@"
    echo "SNOWFLAKE_ACCOUNT=org-acct"; echo "DEFAULT_AGENT_FQN=DB.SCH.AGENT"; echo "SLACK_QUERY_WAREHOUSE=WH"
    echo "SLACK_AUTH_MODE=snowflake-oauth"; echo "NETWORK_MODE=$NM"
    echo "SLACK_SIGNING_SECRET=sign-value"; echo "SLACK_BOT_TOKEN=xoxb-bot-value"; echo "SLACK_TEAM_ID=T0001"
    echo "SLACK_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345"
    echo "SLACK_CLIENT_ID=cid"; echo "SLACK_CLIENT_SECRET=csecret"; echo "EDGE_PUBLIC_URL=https://edge.example"
    echo "SPCS_BASE=https://svc.example"; echo "SPCS_PAT=pat-value"; echo "SLACK_KV_NAMESPACE_ID=$KV"
    echo "SNOWFLAKE_ACCOUNT_URL=https://org-acct.snowflakecomputing.com"
    echo "SNOWFLAKE_OAUTH_CLIENT_ID=sfid"; echo "SNOWFLAKE_OAUTH_CLIENT_SECRET=sfsecret"; } > "$f"; chmod 600 "$f"
}
run() { # name want env-file script args...
  local name="$1" want="$2" env="$3" script="$4"; shift 4
  local rc=0
  ENV_FILE="$env" PATH="$TMP/bin:$PATH" bash "$S/$script" "$@" >"$TMP/out" 2>&1 || rc=$?
  expect_rc "$name" "$want" "$rc"
}

# validate-env
NM=public; mkenv "$TMP/ok.env"
run "validate-env accepts a valid public env" 0 "$TMP/ok.env" validate-env.sh
NM=privatelink; mkenv "$TMP/ph.env" "SPCS_VPC_SERVICE_ID=REPLACE_WITH_VPC_SERVICE_ID"
run "validate-env rejects a placeholder VPC id" 1 "$TMP/ph.env" validate-env.sh
NM=public; mkenv "$TMP/kvph.env" "SLACK_KV_NAMESPACE_ID=REPLACE_WITH_KV_NAMESPACE_ID"
run "validate-env rejects a placeholder KV id" 1 "$TMP/kvph.env" validate-env.sh
mkenv "$TMP/bad.env" "EDGE_PUBLIC_URL=http://insecure.example/path"
run "validate-env rejects a non-https edge" 1 "$TMP/bad.env" validate-env.sh
mkenv "$TMP/pages.env" "EDGE_PUBLIC_URL=https://x.pages.dev"
run "validate-env rejects pages.dev" 1 "$TMP/pages.env" validate-env.sh
mkenv "$TMP/xoxp.env" "SLACK_BOT_TOKEN=xoxp-user-token"
run "validate-env rejects a non-bot token" 1 "$TMP/xoxp.env" validate-env.sh
mkenv "$TMP/sock.env" "SLACK_TRANSPORT=socket"
run "validate-env rejects socket transport" 1 "$TMP/sock.env" validate-env.sh
mkenv "$TMP/pat24.env" "SLACK_AUTH_MODE=pat" "SLACK_SHARED_SECRET=short-secret-24-chars!" "SNOWFLAKE_PAT=pat-value"
run "validate-env rejects a 24-char shared secret" 1 "$TMP/pat24.env" validate-env.sh
mkenv "$TMP/nosecret.env" "SLACK_SHARED_SECRET="
run "validate-env requires a shared secret in oauth modes" 1 "$TMP/nosecret.env" validate-env.sh
mkenv "$TMP/pat32.env" "SLACK_AUTH_MODE=pat" "SLACK_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345" "SNOWFLAKE_PAT=pat-value"
run "validate-env accepts a 32-char shared secret in pat mode" 0 "$TMP/pat32.env" validate-env.sh
mkenv "$TMP/kp.env" "SLACK_AUTH_MODE=keypair-service" "SLACK_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345" "SNOWFLAKE_USER=svc" "SNOWFLAKE_PRIVATE_KEY=pem"
run "validate-env rejects keypair-service without SLACK_ALLOW_KEYPAIR" 1 "$TMP/kp.env" validate-env.sh
mkenv "$TMP/kpok.env" "SLACK_ALLOW_KEYPAIR=1" "SLACK_AUTH_MODE=keypair-service" "SLACK_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345" "SNOWFLAKE_USER=svc" "SNOWFLAKE_PRIVATE_KEY=pem"
run "validate-env accepts keypair-service with SLACK_ALLOW_KEYPAIR" 0 "$TMP/kpok.env" validate-env.sh
mkenv "$TMP/team.env" "SLACK_TEAM_ID=W0001"
run "validate-env rejects a team id that is not T…" 1 "$TMP/team.env" validate-env.sh
mkenv "$TMP/noteam.env" "SLACK_TEAM_ID="
run "validate-env requires SLACK_TEAM_ID" 1 "$TMP/noteam.env" validate-env.sh
mkenv "$TMP/wbok.env" "SLACK_ALLOW_WRITEBACK=1" "SLACK_WRITEBACK_KINDS=postMessage, scheduleMessage,createCanvas,openUrl" \
  "SLACK_WRITEBACK_CHANNELS=C0123ABC,G0456DEF" "SLACK_CHANNEL_ADMINS=U0123ABC,W0456DEF" \
  "SLACK_STATE_TABLE=AGENTS_SLACK_APP_DB.STATE.SLACK_STATE"
run "validate-env accepts the write-back and state keys" 0 "$TMP/wbok.env" validate-env.sh
mkenv "$TMP/wbkind.env" "SLACK_ALLOW_WRITEBACK=1" "SLACK_WRITEBACK_KINDS=postMessage,deleteMessage"
run "validate-env rejects an unknown write-back kind" 1 "$TMP/wbkind.env" validate-env.sh
mkenv "$TMP/wballow.env" "SLACK_ALLOW_WRITEBACK=yes"
run "validate-env rejects a non-boolean SLACK_ALLOW_WRITEBACK" 1 "$TMP/wballow.env" validate-env.sh
mkenv "$TMP/wbchan.env" "SLACK_WRITEBACK_CHANNELS=C0123ABC,#general"
run "validate-env rejects a channel name in SLACK_WRITEBACK_CHANNELS" 1 "$TMP/wbchan.env" validate-env.sh
mkenv "$TMP/admins.env" "SLACK_CHANNEL_ADMINS=U0123ABC,alice@example.com"
run "validate-env rejects an email in SLACK_CHANNEL_ADMINS" 1 "$TMP/admins.env" validate-env.sh
mkenv "$TMP/table.env" "SLACK_STATE_TABLE=DB.STATE.\"slack-state\""
run "validate-env rejects a quoted SLACK_STATE_TABLE" 1 "$TMP/table.env" validate-env.sh
mkenv "$TMP/table4.env" "SLACK_STATE_TABLE=A.B.C.D"
run "validate-env rejects a four-part SLACK_STATE_TABLE" 1 "$TMP/table4.env" validate-env.sh

# fill-dev-secrets --output (never applies)
mkdir -p "$TMP/outsql"
run "fill-dev-secrets snowflake-oauth" 0 "$TMP/ok.env" fill-dev-secrets.sh --output "$TMP/outsql/fill.sql"
fill="$(cat "$TMP/outsql/fill.sql")"
check "fill SQL uses schema CONFIG" "$fill" "AGENTS_SLACK_APP_DB.CONFIG.SLACK_BOT_TOKEN"
check "fill SQL grants the service role" "$fill" "TO ROLE AGENTS_SLACK_USER"
check "fill SQL derives ALLOWED_ORIGINS" "$fill" "AGENTS_SLACK_APP_DB.CONFIG.ALLOWED_ORIGINS SET SECRET_STRING = 'https://edge.example'"
check "fill SQL maps SNOWFLAKE_ACCOUNT_NAME" "$fill" "SNOWFLAKE_ACCOUNT_NAME SET SECRET_STRING = 'org-acct'"
refute "fill SQL skips unset SNOWFLAKE_PAT" "$fill" "CONFIG.SNOWFLAKE_PAT"
run "fill-dev-secrets honours SECRET_SCHEMA" 0 "$TMP/ok.env" fill-dev-secrets.sh --output "$TMP/outsql/fill2.sql"
SECRET_SCHEMA=CONFIG_X ENV_FILE="$TMP/ok.env" bash "$S/fill-dev-secrets.sh" --output "$TMP/outsql/fill2.sql" >/dev/null
check "fill SQL uses CONFIG_X" "$(cat "$TMP/outsql/fill2.sql")" "AGENTS_SLACK_APP_DB.CONFIG_X"
run "fill-dev-secrets refuses pat mode without a shared secret" 1 "$TMP/pat24.env" fill-dev-secrets.sh --output "$TMP/outsql/x.sql"
run "fill-dev-secrets refuses oauth mode without a shared secret" 1 "$TMP/nosecret.env" fill-dev-secrets.sh --output "$TMP/outsql/x.sql"
NM=public; mkenv "$TMP/nokp.env" "SLACK_AUTH_MODE=keypair-service" "SLACK_SHARED_SECRET=abcdefghijklmnopqrstuvwxyz012345"
run "fill-dev-secrets refuses keypair-service without a key" 1 "$TMP/nokp.env" fill-dev-secrets.sh --output "$TMP/outsql/x.sql"

# create-app --dry-run renders and calls nothing
: > "$TMP/calls.log"
run "create-app --dry-run" 0 "$TMP/ok.env" create-app.sh --dry-run
app="$(cat "$TMP/out")"
check "manifest events URL" "$app" "https://edge.example/api/slack/events"
check "manifest Slack OIDC redirect" "$app" "https://edge.example/link/slack/callback"
check "manifest unfurl host" "$app" '"edge.example"'
refute "manifest has no placeholder" "$app" '${'
refute "create-app --dry-run calls nothing" "$(cat "$TMP/calls.log")" "stub"
run "create-app refuses pages.dev" 1 "$TMP/pages.env" create-app.sh --dry-run
mkenv "$TMP/appid.env" "SLACK_APP_ID=A0001" "SLACK_CONFIG_TOKEN=xoxe-config"
run "create-app refuses a second create when SLACK_APP_ID is set" 1 "$TMP/appid.env" create-app.sh
run "create-app --update needs SLACK_APP_ID" 1 "$TMP/ok.env" create-app.sh --update
: > "$TMP/calls.log"
run "create-app --icon --dry-run" 0 "$TMP/appid.env" create-app.sh --icon --dry-run
refute "create-app --icon --dry-run calls nothing" "$(cat "$TMP/calls.log")" "stub"
run "create-app --icon with --update is refused" 1 "$TMP/appid.env" create-app.sh --icon --update
mkenv "$TMP/cfg.env" "SLACK_CONFIG_TOKEN=xoxe-config"
run "create-app --icon needs SLACK_APP_ID" 1 "$TMP/cfg.env" create-app.sh --icon
# The curl stub returns no JSON, so the call counts as rejected; check what was sent.
run "create-app --icon fails closed on a bad response" 1 "$TMP/appid.env" create-app.sh --icon
calls="$(cat "$TMP/calls.log")"
check "create-app --icon calls apps.icon.set" "$calls" "https://slack.com/api/apps.icon.set"
check "create-app --icon sends the app id" "$calls" "app_id=A0001"
check "create-app --icon sends icon.png" "$calls" "apps/slack/icon.png;type=image/png"
refute "create-app --icon keeps the token out of argv" "$calls" "xoxe-config"
check "create-app --icon prints the manual fallback" "$(cat "$TMP/out")" "Basic Information > Display Information"

# create-oauth-integration dry run
: > "$TMP/calls.log"
run "create-oauth-integration dry run" 0 "$TMP/ok.env" create-oauth-integration.sh
oi="$(cat "$TMP/out")"
check "oauth redirect uses the edge host" "$oi" "OAUTH_REDIRECT_URI = 'https://edge.example/link/callback'"
check "oauth attaches the network policy" "$oi" "ALTER SECURITY INTEGRATION AGENTS_SLACK_OAUTH SET NETWORK_POLICY = AGENTS_SLACK_INGRESS_POLICY"
refute "oauth dry run calls nothing" "$(cat "$TMP/calls.log")" "stub"
run "create-oauth-integration refuses pages.dev" 1 "$TMP/pages.env" create-oauth-integration.sh

# mint-svc-pat
run "mint-svc-pat refuses when SPCS_PAT is set" 1 "$TMP/ok.env" mint-svc-pat.sh
grep -v '^SPCS_PAT=' "$TMP/ok.env" > "$TMP/nopat.env"; chmod 600 "$TMP/nopat.env"
: > "$TMP/calls.log"
run "mint-svc-pat plan" 0 "$TMP/nopat.env" mint-svc-pat.sh
check "mint plan shows ROLE_RESTRICTION" "$(cat "$TMP/out")" "ROLE_RESTRICTION = 'AGENTS_SLACK_USER'"
refute "mint plan calls nothing" "$(cat "$TMP/calls.log")" "stub"

# set-edge-secrets generates both secrets and never echoes values
cp "$TMP/ok.env" "$TMP/edge.env"
run "set-edge-secrets with a stubbed wrangler" 0 "$TMP/edge.env" set-edge-secrets.sh
es="$(cat "$TMP/out")"
check "set-edge-secrets generated EDGE_SESSION_SECRET" "$(cat "$TMP/edge.env")" "EDGE_SESSION_SECRET="
check "set-edge-secrets generated BOT_LINK_SECRET" "$(cat "$TMP/edge.env")" "BOT_LINK_SECRET="
check "set-edge-secrets put SNOWFLAKE_OAUTH_CLIENT_SECRET" "$es" "set   SNOWFLAKE_OAUTH_CLIENT_SECRET"
refute "set-edge-secrets does not echo values" "$es" "sfsecret"
refute "set-edge-secrets does not echo the PAT" "$es" "pat-value"
run "set-edge-secrets refuses pages.dev" 1 "$TMP/pages.env" set-edge-secrets.sh

# deploy-edge renders a temp config and removes it
rm -f "$TMP/rendered.json"
run "deploy-edge --no-build (public)" 0 "$TMP/ok.env" deploy-edge.sh --no-build
check "deploy-edge rendered the KV id" "$(cat "$TMP/rendered.json" 2>/dev/null)" "\"id\": \"$KV\""
refute "deploy-edge left no placeholder KV id" "$(cat "$TMP/rendered.json" 2>/dev/null)" "REPLACE_WITH_KV_NAMESPACE_ID"
if [[ -e "$ROOT/packages/slack-edge/wrangler.deploy.tmp.json" ]]; then echo "FAIL deploy-edge left its temp config"; FAILS=$((FAILS+1)); else echo "ok   deploy-edge removed its temp config"; fi
NM=privatelink; mkenv "$TMP/pl.env" "SPCS_VPC_SERVICE_ID=vpc-123"
run "deploy-edge --no-build (privatelink)" 0 "$TMP/pl.env" deploy-edge.sh --no-build
check "deploy-edge rendered the VPC id" "$(cat "$TMP/rendered.json" 2>/dev/null)" '"service_id": "vpc-123"'
check "deploy-edge used --env privatelink" "$(cat "$TMP/calls.log")" "--env privatelink"
run "deploy-edge refuses a placeholder KV id" 1 "$TMP/kvph.env" deploy-edge.sh --no-build
NM=public

# teardown: guards and plan, with a snow stub that reports the account name.
mkdir -p "$TMP/tdbin"
for tool in curl wrangler npx; do printf '#!/usr/bin/env bash\nexit 1\n' > "$TMP/tdbin/$tool"; chmod +x "$TMP/tdbin/$tool"; done
cat > "$TMP/tdbin/snow" <<STUB
#!/usr/bin/env bash
echo "[stub snow] \$*" >> "$TMP/td.log"
echo "[{\"A\":\"\${STUB_ACCOUNT:-ACCT}\"}]"
STUB
chmod +x "$TMP/tdbin/snow"
td() { ENV_FILE="$TMP/ok.env" PATH="$TMP/tdbin:$PATH" bash "$S/teardown.sh" "$@"; }
rc=0; td plan >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown plan is read-only and succeeds" 0 "$rc"
tdo="$(cat "$TMP/td.out")"
for o in "worker agents-embed-slack" "kv namespace $KV" "service AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK" \
         "compute pool AGENTS_SLACK_APP_POOL" "integration AGENTS_SLACK_EAI" "network rule AGENTS_SLACK_APP_DB.PUBLIC.SF_EGRESS" \
         "network rule AGENTS_SLACK_APP_DB.PUBLIC.SLACK_EGRESS" "integration AGENTS_SLACK_OAUTH" "database AGENTS_SLACK_APP_DB" \
         "user AGENTS_SLACK_SVC" "role AGENTS_SLACK_USER"; do
  check "teardown plan lists $o" "$tdo" "$o"
done
check "teardown plan marks missing objects" "$tdo" "missing"
if grep -Eqi 'DROP ' "$TMP/td.log"; then echo "FAIL teardown plan ran a DROP"; FAILS=$((FAILS+1)); else echo "ok   teardown plan runs no DROP"; fi
rc=0; td down >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown down refuses without --yes" 1 "$rc"
rc=0; STUB_ACCOUNT=OTHER td down --yes >"$TMP/td.out" 2>&1 || rc=$?
expect_rc "teardown refuses an account mismatch" 1 "$rc"
check "teardown mismatch message" "$(cat "$TMP/td.out")" "refusing to change anything"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
