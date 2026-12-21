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
check "mint-svc-pat sources scripts/lib/pat.sh" "$(cat "$S/mint-svc-pat.sh")" 'source "$ROOT/scripts/lib/pat.sh"'
check "mint-svc-pat role is AGENTS_SLACK_USER" "$(cat "$S/mint-svc-pat.sh")" 'ROLE="AGENTS_SLACK_USER"'
check "mint-svc-pat PAT name" "$(cat "$S/mint-svc-pat.sh")" 'PAT_NAME="AGENTS_SLACK_INGRESS_PAT"'
pol="$(cat "$S/set-svc-network-policy.sh")"
check "set-svc-network-policy sources scripts/lib/svc-policy.sh" "$pol" 'source "$ROOT/scripts/lib/svc-policy.sh"'
check "set-svc-network-policy default user is the service user" "$pol" 'DEFAULT_USER="AGENTS_SLACK_SVC"'
check "set-svc-network-policy default service" "$pol" 'DEFAULT_SERVICE="AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK"'
check "set-svc-network-policy policy name" "$pol" 'POLICY="AGENTS_SLACK_INGRESS_POLICY"'
refute "set-svc-network-policy never defaults to SNOWFLAKE_USER" "$pol" 'envval SNOWFLAKE_USER'
raw="$(grep -nE '(^|then |else |\$\()[[:space:]]*snow (sql|spcs)' "$S"/*.sh || true)"
if [[ -z "$raw" ]]; then echo "ok   no raw snow sql / snow spcs (snow_sql, snow_registry_login)"; else echo "FAIL raw snow call: $raw"; FAILS=$((FAILS+1)); fi
writers="$(grep -nE '>> *"\$(ENV_FILE|ROOT_ENV)"|set_key|SYNC_VAL|cat "\$TMP" > "\$ENV_FILE"' "$S"/*.sh || true)"
if [[ -z "$writers" ]]; then echo "ok   every .env write goes through env_set"; else echo "FAIL hand-rolled .env writer: $writers"; FAILS=$((FAILS+1)); fi
for f in sync-env set-edge-secrets deploy-edge deploy-spcs create-app; do
  check "$f.sh sources env-write.sh" "$(cat "$S/$f.sh")" 'scripts/lib/env-write.sh"'
done
dsp_src="$(cat "$S/deploy-spcs.sh")"
check "deploy-spcs passes CONN to the smoke test" "$dsp_src" 'CONN="$CONN" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash'
check "deploy-spcs exports CONN" "$dsp_src" 'export CONN'
check "deploy-spcs --create validates with VALIDATE_FOR=spcs-create" "$dsp_src" 'echo spcs-create'
check "teardown sources policy-detach.sh" "$(cat "$S/teardown.sh")" 'scripts/lib/policy-detach.sh"'
check "teardown sources role-grants.sh" "$(cat "$S/teardown.sh")" 'scripts/lib/role-grants.sh"'
check "validate-env --live calls live_snowflake_checks" "$(cat "$S/validate-env.sh")" 'live_snowflake_checks AGENTS_SLACK_USER'
check "deploy-edge KV title is SLACK_BOT_LINKS" "$(cat "$S/deploy-edge.sh")" 'KV_TITLE="SLACK_BOT_LINKS"'
refute "deploy-edge no longer suggests the BOT_LINKS title" "$(cat "$S/deploy-edge.sh")" 'namespace create BOT_LINKS'
check ".env.example lists SLACK_CONFIG_REFRESH_TOKEN" "$(cat "$ROOT/apps/slack/.env.example")" 'SLACK_CONFIG_REFRESH_TOKEN='
check "create-dev-service.sql keeps its placeholders" "$svc" "REPLACE_WITH_SLACK_QUERY_WAREHOUSE"
for f in "$S"/*.sh; do
  check "$(basename "$f") uses set -euo pipefail" "$(cat "$f")" "set -euo pipefail"
done

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/sf"
: > "$TMP/calls.log"
printf '#!/usr/bin/env bash\necho "[stub wrangler] $*" >> "%s/calls.log"\nexit 0\n' "$TMP" > "$TMP/bin/wrangler"
# curl stub: logs argv. Answers the Cloudflare IP list, /healthz (CURL_HEALTHZ_CODE, CURL_HEALTHZ_BODY) and the Slack
# API: tooling.tokens.rotate (CURL_ROTATE overrides the reply; the posted refresh token is kept in rotate.sent) and
# apps.manifest.*. Anything else (apps.icon.set included) gets an empty body.
cat > "$TMP/bin/curl" <<STUB
#!/usr/bin/env bash
T="$TMP"
STUB
cat >> "$TMP/bin/curl" <<'STUB'
echo "[stub curl] $*" >> "$T/calls.log"
url=""; wfmt=0
for a in "$@"; do
  case "$a" in
    http*) url="$a" ;;
    -w) wfmt=1 ;;
    refresh_token@*) cat "${a#refresh_token@}" > "$T/rotate.sent" ;;
  esac
done
case "$url" in
  https://www.cloudflare.com/ips-v4) printf '173.245.48.0/20\n103.21.244.0/22\n' ;;
  */healthz) if (( wfmt )); then printf '%s' "${CURL_HEALTHZ_CODE:-000}"; else printf '%s' "${CURL_HEALTHZ_BODY:-}"; fi ;;
  https://slack.com/api/tooling.tokens.rotate)
    if [[ -n "${CURL_ROTATE+x}" ]]; then printf '%s' "$CURL_ROTATE"
    else printf '{"ok":true,"token":"xoxe.xoxp-1-NEWACCESS","refresh_token":"xoxe-1-NEWREFRESH","exp":1}'; fi ;;
  https://slack.com/api/apps.manifest.create|https://slack.com/api/apps.manifest.update) printf '{"ok":true,"app_id":"A0NEW"}' ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/curl"
# npx stub: logs argv, keeps each secret put value in secret_<KEY>, a copy of the rendered deploy config, and answers
# wrangler deployments list (WORKER_MISSING=1: no Worker) and kv namespace list/create (KV_LIST, KV_LIST_FAIL=1).
cat > "$TMP/bin/npx" <<STUB
#!/usr/bin/env bash
T="$TMP"
STUB
cat >> "$TMP/bin/npx" <<'STUB'
echo "[stub npx] $*" >> "$T/calls.log"
case "$*" in
  *"secret put"*) all="$*"; k="${all#*secret put }"; k="${k%% *}"; cat > "$T/secret_$k" ;;
  *"deployments list"*) [[ "${WORKER_MISSING:-0}" == 1 ]] && exit 1 ;;
  *"kv namespace list"*) [[ "${KV_LIST_FAIL:-0}" == 1 ]] && exit 1; printf '%s' "${KV_LIST:-}" ;;
  *"kv namespace create"*) printf 'Creating namespace\nSuccess!\n{ "binding": "SLACK_BOT_LINKS", "id": "fedcba9876543210fedcba9876543210" }\n' ;;
  *"wrangler deploy"*) if [[ -f wrangler.deploy.tmp.json ]]; then cp wrangler.deploy.tmp.json "$T/rendered.json"; fi ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/npx"
cat > "$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == push ]] && echo "latest: digest: sha256:1111111111111111111111111111111111111111111111111111111111111111 size: 1"
exit 0
STUB
chmod +x "$TMP/bin/docker"
# Stateful snow stub. $TMP/sf/role_<NAME>, np_<NAME> and service exist until dropped (CREATE SERVICE in a -f file
# makes service); sf/attached lists the users a network policy is still attached to, sf/user_policy_<USER> each user's
# own policy. The last -f file is kept as snow-last.sql.
cat > "$TMP/bin/snow" <<STUB
#!/usr/bin/env bash
T="$TMP"
STUB
cat >> "$TMP/bin/snow" <<'STUB'
echo "[stub snow] $*" >> "$T/calls.log"
q=""; f=""
while [[ $# -gt 0 ]]; do case "$1" in -q) q="$2"; shift 2 ;; -f) f="$2"; shift 2 ;; *) shift ;; esac; done
sf="$T/sf"; mkdir -p "$sf"
if [[ -n "$f" ]]; then
  cp "$f" "$T/snow-last.sql"
  if grep -q 'CREATE SERVICE' "$f"; then touch "$sf/service"; fi
  exit 0
fi
case "$q" in
  *CURRENT_ACCOUNT_NAME*) echo "[{\"A\":\"${STUB_ACCOUNT:-ACCT}\"}]" ;;
  "SHOW ROLES LIKE "*) r="${q#*\'}"; r="${r%\'*}"; if [[ -f "$sf/role_$r" ]]; then echo "[{\"name\":\"$r\"}]"; else echo '[]'; fi ;;
  "DROP ROLE IF EXISTS "*) rm -f "$sf/role_${q##* }" ;;
  "SHOW NETWORK POLICIES"*) printf '['; for p in "$sf"/np_*; do [[ -e "$p" ]] && printf '{"name":"%s"},' "${p##*/np_}"; done; echo '{}]' ;;
  "DROP NETWORK POLICY IF EXISTS "*)
    u="$(head -1 "$sf/attached" 2>/dev/null || true)"
    if [[ -n "$u" ]]; then
      printf '001492 (42601): Network policy %s cannot be dropped because it is attached to USER with name %s.\n' "${q##* }" "$u" >&2
      exit 1
    fi
    rm -f "$sf/np_${q##* }" ;;
  "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER "*)
    u="${q##* }"; v="$(cat "$sf/user_policy_$u" 2>/dev/null || true)"
    if [[ -n "$v" ]]; then echo "[{\"level\":\"USER\",\"value\":\"$v\"}]"; else echo '[{"level":"","value":""}]'; fi ;;
  "ALTER USER "*" UNSET NETWORK_POLICY")
    u="${q#ALTER USER }"; u="${u%% *}"; { grep -vx "$u" "$sf/attached" || true; } > "$sf/a.tmp"; mv "$sf/a.tmp" "$sf/attached" ;;
  "ALTER USER "*" ADD PROGRAMMATIC ACCESS TOKEN "*) echo '[{"token_name":"AGENTS_SLACK_INGRESS_PAT","token_secret":"minted-pat-value"}]' ;;
  "SHOW GRANTS TO ROLE "*) [[ "${SNOW_GRANTS_FAIL:-0}" == 1 ]] && exit 1; echo "${SNOW_GRANTS:-[]}" ;;
  "DESCRIBE NETWORK POLICY "*) echo "${SNOW_POLICY_DESC:-[]}" ;;
  "SHOW ENDPOINTS"*)
    if [[ -n "${SNOW_ENDPOINTS+x}" ]]; then echo "$SNOW_ENDPOINTS"
    else echo '[{"name":"https","ingress_url":"abc123-myorg-acct-x.snowflakecomputing.app"}]'; fi ;;
  "SHOW SERVICES LIKE "*) if [[ -f "$sf/service" ]]; then echo '[{"name":"AGENTS_SLACK"}]'; else echo '[]'; fi ;;
  "SHOW COLUMNS LIKE 'EXPIRES_AT'"*) echo '[{"column_name":"EXPIRES_AT"}]' ;;
  "SHOW IMAGE REPOSITORIES"*) echo '[{"name":"IMAGE_REPO","repository_url":"org-acct.registry.snowflakecomputing.com/agents_slack_app_db/public/image_repo"}]' ;;
  "DESCRIBE SERVICE "*)
    echo '[{"spec":"spec:\n  containers:\n  - name: agents-slack-app\n    image: /agents_slack_app_db/public/image_repo/agents-slack-app@sha256:0000000000000000000000000000000000000000000000000000000000000000\n    env:\n      SLACK_AUTH_MODE: pat\n"}]' ;;
  *GET_SERVICE_STATUS*) echo '[{"S":"[{\"status\":\"READY\",\"message\":\"Running\"}]"}]' ;;
  "SHOW "*|"DESCRIBE "*|"SELECT "*) echo '[]' ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/snow"
sf_reset() { rm -rf "$TMP/sf"; mkdir -p "$TMP/sf"; : > "$TMP/sf/attached"; : > "$TMP/calls.log"; }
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

# --- shared-lib wrappers, env_set writers and the new flags (stateful stubs above)
# mint-svc-pat (scripts/lib/pat.sh)
run "mint-svc-pat refuses a user outside AGENTS_SLACK_*" 1 "$TMP/nopat.env" mint-svc-pat.sh --user OTHER_SVC
run "mint-svc-pat plan (again)" 0 "$TMP/nopat.env" mint-svc-pat.sh
check "mint plan targets AGENTS_SLACK_SVC" "$(cat "$TMP/out")" "ALTER USER AGENTS_SLACK_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_SLACK_INGRESS_PAT"
cp "$TMP/nopat.env" "$TMP/mint.env"; sf_reset
run "mint-svc-pat --apply" 0 "$TMP/mint.env" mint-svc-pat.sh --apply
check "mint --apply saved SPCS_PAT" "$(cat "$TMP/mint.env")" "SPCS_PAT=minted-pat-value"
refute "mint --apply does not echo the token" "$(cat "$TMP/out")" "minted-pat-value"
perm="$(stat -f '%Lp' "$TMP/mint.env" 2>/dev/null || stat -c '%a' "$TMP/mint.env")"
expect_rc "mint --apply leaves .env at 600" 600 "$perm"

# set-svc-network-policy (scripts/lib/svc-policy.sh): the service user, never SNOWFLAKE_USER from .env
mkenv "$TMP/pol.env" "SNOWFLAKE_USER=SOMEONE_ELSE"; sf_reset
run "set-svc-network-policy plan" 0 "$TMP/pol.env" set-svc-network-policy.sh --nat-cidr 34.1.2.0/24
po="$(cat "$TMP/out")"
check "policy plan targets AGENTS_SLACK_SVC" "$po" "PAT user:          AGENTS_SLACK_SVC"
refute "policy plan ignores SNOWFLAKE_USER" "$po" "SOMEONE_ELSE"
check "policy plan names AGENTS_SLACK_INGRESS_POLICY" "$po" "AGENTS_SLACK_INGRESS_POLICY"
check "policy plan keeps the NAT CIDR" "$po" "34.1.2.0/24"
check "policy plan has the Cloudflare ranges" "$po" "173.245.48.0/20"
refute "policy plan creates nothing" "$(cat "$TMP/calls.log")" "CREATE NETWORK POLICY"
run "set-svc-network-policy refuses a user outside AGENTS_SLACK_*" 1 "$TMP/pol.env" set-svc-network-policy.sh --user ALICE

# validate-env: VALIDATE_FOR, KV, OAuth scope, --live Snowflake checks
grep -v '^SPCS_BASE=' "$TMP/ok.env" > "$TMP/nobase.env"; chmod 600 "$TMP/nobase.env"
run "validate-env requires SPCS_BASE" 1 "$TMP/nobase.env" validate-env.sh
rc=0; VALIDATE_FOR=spcs-create ENV_FILE="$TMP/nobase.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env VALIDATE_FOR=spcs-create only warns about SPCS_BASE" 0 "$rc"
check "validate-env spcs-create warning" "$(cat "$TMP/out")" "SPCS_BASE is unset (deploy-spcs.sh --create saves the ingress URL)"
grep -v '^SLACK_KV_NAMESPACE_ID=' "$TMP/ok.env" > "$TMP/nokv.env"; chmod 600 "$TMP/nokv.env"
run "validate-env only warns about an unset KV id" 0 "$TMP/nokv.env" validate-env.sh
check "validate-env KV hint" "$(cat "$TMP/out")" "deploy-edge.sh --create finds or creates SLACK_BOT_LINKS"
run "validate-env accepts an unset OAuth scope" 0 "$TMP/ok.env" validate-env.sh
check "validate-env names the default scope" "$(cat "$TMP/out")" "pushes session:role:AGENTS_SLACK_USER"
mkenv "$TMP/scope1.env" "SNOWFLAKE_OAUTH_SCOPE=session:role:AGENTS_SLACK_USER"
run "validate-env accepts the default scope" 0 "$TMP/scope1.env" validate-env.sh
mkenv "$TMP/scope2.env" "SNOWFLAKE_OAUTH_SCOPE=refresh_token session:role:ANALYST"
run "validate-env warns about another role" 0 "$TMP/scope2.env" validate-env.sh
check "validate-env names the other role" "$(cat "$TMP/out")" "pins ANALYST, not AGENTS_SLACK_USER"
mkenv "$TMP/scope3.env" "SNOWFLAKE_OAUTH_SCOPE=refresh_token"
run "validate-env rejects a scope without a role" 1 "$TMP/scope3.env" validate-env.sh
sf_reset; echo AGENTS_SLACK_INGRESS_POLICY > "$TMP/sf/user_policy_AGENTS_SLACK_SVC"
GOOD_GRANTS='[{"privilege":"USAGE","granted_on":"AGENT","name":"DB.SCH.AGENT"},{"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK!ALL_ENDPOINTS_USAGE"}]'
POLICY_DESC='[{"name":"ALLOWED_IP_LIST","value":"173.245.48.0/20,34.1.2.0/24"}]'
rc=0; CURL_HEALTHZ_CODE=200 SNOW_GRANTS="$GOOD_GRANTS" SNOW_POLICY_DESC="$POLICY_DESC" ENV_FILE="$TMP/ok.env" PATH="$TMP/bin:$PATH" \
  bash "$S/validate-env.sh" --live -c dev >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env --live -c dev" 0 "$rc"
lv="$(cat "$TMP/out")"
check "live: account" "$lv" "snow connection is account ACCT"
check "live: agent grant" "$lv" "AGENTS_SLACK_USER has USAGE on agent DB.SCH.AGENT"
check "live: endpoint grant" "$lv" "AGENTS_SLACK_USER holds a service role on AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK"
check "live: no secret grants" "$lv" "AGENTS_SLACK_USER holds no secret grants"
check "live: service user policy" "$lv" "AGENTS_SLACK_SVC uses network policy AGENTS_SLACK_INGRESS_POLICY"
check "live: uses -c" "$(cat "$TMP/calls.log")" "[stub snow] sql -c dev --enable-templating none"
rc=0; CURL_HEALTHZ_CODE=200 SNOW_GRANTS='[{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_SLACK_APP_DB.CONFIG.SLACK_BOT_TOKEN"}]' \
  ENV_FILE="$TMP/ok.env" PATH="$TMP/bin:$PATH" bash "$S/validate-env.sh" --live >"$TMP/out" 2>&1 || rc=$?
expect_rc "validate-env --live fails on a secret grant" 1 "$rc"
check "live: names the secret grant" "$(cat "$TMP/out")" "holds grants on secret"

# set-edge-secrets: env_set for generated secrets, the default OAuth scope
rm -f "$TMP"/secret_*
cp "$TMP/ok.env" "$TMP/edge2.env"
run "set-edge-secrets pushes the default scope" 0 "$TMP/edge2.env" set-edge-secrets.sh
check "set-edge-secrets says it used the default scope" "$(cat "$TMP/out")" "default SNOWFLAKE_OAUTH_SCOPE=session:role:AGENTS_SLACK_USER"
check "set-edge-secrets pushed session:role:AGENTS_SLACK_USER" "$(cat "$TMP/secret_SNOWFLAKE_OAUTH_SCOPE" 2>/dev/null)" "session:role:AGENTS_SLACK_USER"
expect_rc "set-edge-secrets wrote one EDGE_SESSION_SECRET" 1 "$(grep -c '^EDGE_SESSION_SECRET=' "$TMP/edge2.env")"
perm="$(stat -f '%Lp' "$TMP/edge2.env" 2>/dev/null || stat -c '%a' "$TMP/edge2.env")"
expect_rc "set-edge-secrets leaves .env at 600" 600 "$perm"
before="$(grep '^BOT_LINK_SECRET=' "$TMP/edge2.env")"
run "set-edge-secrets re-run" 0 "$TMP/edge2.env" set-edge-secrets.sh
if [[ "$before" == "$(grep '^BOT_LINK_SECRET=' "$TMP/edge2.env")" ]]; then echo "ok   set-edge-secrets keeps a generated secret"; else echo "FAIL set-edge-secrets regenerated BOT_LINK_SECRET"; FAILS=$((FAILS+1)); fi
refute "set-edge-secrets re-run does not echo the secret" "$(cat "$TMP/out")" "${before#BOT_LINK_SECRET=}"
mkenv "$TMP/scoped.env" "SNOWFLAKE_OAUTH_SCOPE=session:role:ANALYST"
run "set-edge-secrets keeps an explicit scope" 0 "$TMP/scoped.env" set-edge-secrets.sh
check "set-edge-secrets pushed the explicit scope" "$(cat "$TMP/secret_SNOWFLAKE_OAUTH_SCOPE")" "session:role:ANALYST"
rm -f "$TMP"/secret_*
cp "$TMP/pat32.env" "$TMP/patedge.env"
run "set-edge-secrets in pat mode" 0 "$TMP/patedge.env" set-edge-secrets.sh
if [[ -e "$TMP/secret_SNOWFLAKE_OAUTH_SCOPE" ]]; then echo "FAIL set-edge-secrets pushed an OAuth scope in pat mode"; FAILS=$((FAILS+1)); else echo "ok   set-edge-secrets pushes no OAuth scope in pat mode"; fi

# deploy-edge: the SLACK_BOT_LINKS namespace, found by title or created with --create, checked by id when set
KV2=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
cp "$TMP/nokv.env" "$TMP/kv1.env"
run "deploy-edge refuses an unset KV id without --create" 1 "$TMP/kv1.env" deploy-edge.sh --no-build
: > "$TMP/calls.log"; rm -f "$TMP/rendered.json"
rc=0; KV_LIST="[{\"id\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\",\"title\":\"BOT_LINKS\"},{\"id\":\"$KV2\",\"title\":\"SLACK_BOT_LINKS\"}]" \
  ENV_FILE="$TMP/kv1.env" PATH="$TMP/bin:$PATH" bash "$S/deploy-edge.sh" --create --no-build >"$TMP/out" 2>&1 || rc=$?
expect_rc "deploy-edge --create finds SLACK_BOT_LINKS by title" 0 "$rc"
check "deploy-edge saved the found id" "$(cat "$TMP/kv1.env")" "SLACK_KV_NAMESPACE_ID=$KV2"
check "deploy-edge rendered the found id" "$(cat "$TMP/rendered.json" 2>/dev/null)" "\"id\": \"$KV2\""
refute "deploy-edge did not create a namespace" "$(cat "$TMP/calls.log")" "kv namespace create"
cp "$TMP/nokv.env" "$TMP/kv2.env"; : > "$TMP/calls.log"
rc=0; KV_LIST='[]' ENV_FILE="$TMP/kv2.env" PATH="$TMP/bin:$PATH" bash "$S/deploy-edge.sh" --create --no-build >"$TMP/out" 2>&1 || rc=$?
expect_rc "deploy-edge --create creates SLACK_BOT_LINKS" 0 "$rc"
check "deploy-edge created the SLACK_BOT_LINKS title" "$(cat "$TMP/calls.log")" "wrangler kv namespace create SLACK_BOT_LINKS --update-config=false"
check "deploy-edge saved the new id" "$(cat "$TMP/kv2.env")" "SLACK_KV_NAMESPACE_ID=fedcba9876543210fedcba9876543210"
rc=0; KV_LIST="[{\"id\":\"$KV2\",\"title\":\"SLACK_BOT_LINKS\"}]" ENV_FILE="$TMP/ok.env" PATH="$TMP/bin:$PATH" \
  bash "$S/deploy-edge.sh" --no-build >"$TMP/out" 2>&1 || rc=$?
expect_rc "deploy-edge refuses a KV id the account does not have" 1 "$rc"
: > "$TMP/calls.log"
rc=0; KV_LIST="[{\"id\":\"$KV\",\"title\":\"BOT_LINKS\"}]" ENV_FILE="$TMP/ok.env" PATH="$TMP/bin:$PATH" \
  bash "$S/deploy-edge.sh" --create --no-build >"$TMP/out" 2>&1 || rc=$?
expect_rc "deploy-edge keeps a set id found by id (older title)" 0 "$rc"
refute "deploy-edge never replaces a set id" "$(cat "$TMP/calls.log")" "kv namespace create"
check "deploy-edge kept the set id" "$(grep '^SLACK_KV_NAMESPACE_ID=' "$TMP/ok.env")" "SLACK_KV_NAMESPACE_ID=$KV"

# sync-env: env_set for the app file and the generated root secret
printf 'SNOWFLAKE_ACCOUNT=org-acct\nSLACK_CONFIG_TOKEN=xoxe.xoxp-cfg-value\nSLACK_CONFIG_REFRESH_TOKEN=xoxe-1-refresh-value\nSLACK_SIGNING_SECRET=sign-value\n' > "$TMP/root.env"
rm -f "$TMP/sync.env"
rc=0; ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "sync-env fills the app file" 0 "$rc"
check "sync-env copies SLACK_CONFIG_REFRESH_TOKEN" "$(cat "$TMP/sync.env")" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-refresh-value"
check "sync-env copies SLACK_CONFIG_TOKEN" "$(cat "$TMP/sync.env")" "SLACK_CONFIG_TOKEN=xoxe.xoxp-cfg-value"
expect_rc "sync-env generated one root SLACK_SHARED_SECRET" 1 "$(grep -c '^SLACK_SHARED_SECRET=' "$TMP/root.env")"
refute "sync-env never prints values" "$(cat "$TMP/out")" "refresh-value"
perm="$(stat -f '%Lp' "$TMP/sync.env" 2>/dev/null || stat -c '%a' "$TMP/sync.env")"
expect_rc "sync-env writes the app file at 600" 600 "$perm"
ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" >/dev/null 2>&1
expect_rc "sync-env re-run keeps one root SLACK_SHARED_SECRET" 1 "$(grep -c '^SLACK_SHARED_SECRET=' "$TMP/root.env")"
sed -i.bak 's/^SLACK_SIGNING_SECRET=.*/SLACK_SIGNING_SECRET=sign-rotated/' "$TMP/root.env"
rc=0; ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" >"$TMP/out" 2>&1 || rc=$?
check "sync-env reports a kept key that differs from the root" "$(cat "$TMP/out")" "drift SLACK_SIGNING_SECRET"
refute "  the drift line names no value" "$(cat "$TMP/out")" "sign-rotated"
check "  and keeps the value" "$(cat "$TMP/sync.env")" "SLACK_SIGNING_SECRET=sign-value"
rc=0; ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" --refresh=SLACK_SIGNING_SECRET >"$TMP/out" 2>&1 || rc=$?
check "sync-env --refresh=KEY replaces that key" "$(cat "$TMP/sync.env")" "SLACK_SIGNING_SECRET=sign-rotated"
sed -i.bak 's/^SLACK_CONFIG_REFRESH_TOKEN=.*/SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-rotated-by-create-app/' "$TMP/sync.env"
ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" --force >/dev/null 2>&1
check "sync-env --force keeps the config token create-app.sh rotated" "$(cat "$TMP/sync.env")" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-rotated-by-create-app"
ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" --refresh=SLACK_CONFIG_REFRESH_TOKEN >/dev/null 2>&1
check "  --refresh=KEY still copies it" "$(cat "$TMP/sync.env")" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-refresh-value"
sed -i.bak 's/^SLACK_SIGNING_SECRET=.*/SLACK_SIGNING_SECRET=sign-value/' "$TMP/root.env"
ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" --refresh=SLACK_SIGNING_SECRET >/dev/null 2>&1
cp "$TMP/sync.env" "$TMP/sync.before"
ROOT_ENV="$TMP/root.env" ENV_FILE="$TMP/sync.env" bash "$S/sync-env.sh" --check >/dev/null 2>&1 || true
if cmp -s "$TMP/sync.env" "$TMP/sync.before"; then echo "ok   sync-env --check writes nothing"; else echo "FAIL sync-env --check changed the file"; FAILS=$((FAILS+1)); fi

# fill-dev-secrets applies through snow_sql (-c, else SNOWFLAKE_CONNECTION)
mkenv "$TMP/conn.env" "SNOWFLAKE_CONNECTION=dev"; : > "$TMP/calls.log"
run "fill-dev-secrets applies through snow_sql" 0 "$TMP/conn.env" fill-dev-secrets.sh
check "fill-dev-secrets uses SNOWFLAKE_CONNECTION" "$(cat "$TMP/calls.log")" "[stub snow] sql -c dev --enable-templating none --silent -f"
: > "$TMP/calls.log"
run "fill-dev-secrets -c wins" 0 "$TMP/conn.env" fill-dev-secrets.sh -c other
check "fill-dev-secrets uses -c" "$(cat "$TMP/calls.log")" "[stub snow] sql -c other --enable-templating none --silent -f"

# deploy-spcs: --create from create-dev-service.sql, SPCS_BASE, smoke skip, CONN to the smoke test
dsp() { # name want env-file args...
  local name="$1" want="$2" env="$3"; shift 3
  local rc=0
  ENV_FILE="$env" PATH="$TMP/bin:$PATH" READY_TIMEOUT_SECS=5 INGRESS_TIMEOUT_SECS=0 SMOKE_WAIT_S=3 \
    bash "$S/deploy-spcs.sh" --no-build "$@" >"$TMP/out" 2>&1 || rc=$?
  expect_rc "$name" "$want" "$rc"
}
sf_reset
dsp "deploy-spcs refuses a roll when the service is missing" 1 "$TMP/ok.env"
check "deploy-spcs points at --create" "$(cat "$TMP/out")" "First deploy: deploy-spcs.sh --create"
cp "$TMP/nobase.env" "$TMP/create.env"; sf_reset; rm -f "$TMP/snow-last.sql"
export WORKER_MISSING=1
dsp "deploy-spcs --create" 0 "$TMP/create.env" --create -c dev
unset WORKER_MISSING
cs="$(cat "$TMP/snow-last.sql" 2>/dev/null)"
check "create SQL creates the service" "$cs" "CREATE SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK"
check "create SQL sets QUERY_WAREHOUSE" "$cs" "QUERY_WAREHOUSE = WH"
check "create SQL sets the auth mode" "$cs" "SLACK_AUTH_MODE: snowflake-oauth"
check "create SQL sets the edge URL" "$cs" "EDGE_PUBLIC_URL: https://edge.example"
check "create SQL grants the endpoint" "$cs" "GRANT SERVICE ROLE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SLACK_USER"
refute "create SQL has no placeholder" "$cs" "REPLACE_WITH_"
check "create SQL turns on skills in the web chat" "$cs" 'FF_SKILLS: "true"'
check "create SQL turns on file upload in the web chat" "$cs" 'FF_FILE_UPLOAD: "true"'
dso="$(cat "$TMP/out")"
check "deploy-spcs --create validated with spcs-create" "$dso" "SPCS_BASE is unset (deploy-spcs.sh --create saves the ingress URL)"
check "deploy-spcs --create saved SPCS_BASE" "$(cat "$TMP/create.env")" "SPCS_BASE=https://abc123-myorg-acct-x.snowflakecomputing.app"
check "deploy-spcs skips the smoke test before the edge exists" "$dso" "smoke test skipped: the edge is not deployed yet"
check "deploy-spcs --create uses -c" "$(cat "$TMP/calls.log")" "[stub snow] sql -c dev"
dsp "deploy-spcs --create refuses an existing service" 1 "$TMP/create.env" --create
check "deploy-spcs names the existing service" "$(cat "$TMP/out")" "already exists. Drop --create"
: > "$TMP/calls.log"
dsp "deploy-spcs roll with the edge up" 0 "$TMP/create.env" -c dev
dso="$(cat "$TMP/out")"
check "deploy-spcs roll: SPCS_BASE matches" "$dso" "SPCS_BASE matches"
check "deploy-spcs roll runs the smoke test" "$dso" "Smoke test"
expect_rc "deploy-spcs passes -c to the smoke test (READY loop + smoke)" 2 "$(grep -c 'stub snow] sql -c dev .*GET_SERVICE_STATUS' "$TMP/calls.log")"
rm -f "$TMP/snow-last.sql"
dsp "deploy-spcs --sync-features" 0 "$TMP/create.env" --sync-features
al="$(cat "$TMP/snow-last.sql" 2>/dev/null)"
check "--sync-features alters the live spec" "$al" "ALTER SERVICE AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK FROM SPECIFICATION"
check "--sync-features adds FF_SKILLS" "$al" 'FF_SKILLS: "true"'
check "--sync-features adds FF_NATIVE_STREAM_FLAGS" "$al" 'FF_NATIVE_STREAM_FLAGS: "false"'
check "--sync-features says so" "$(cat "$TMP/out")" "feature flags synced from service_spec.yml"
cp "$TMP/ok.env" "$TMP/base.env"; export WORKER_MISSING=1
dsp "deploy-spcs roll with a different SPCS_BASE" 0 "$TMP/base.env"
check "deploy-spcs keeps a different SPCS_BASE" "$(cat "$TMP/base.env")" "SPCS_BASE=https://svc.example"
check "deploy-spcs points at --update-env" "$(cat "$TMP/out")" "Re-run with --update-env to replace it"
dsp "deploy-spcs --update-env" 0 "$TMP/base.env" --update-env
check "deploy-spcs --update-env replaced SPCS_BASE" "$(cat "$TMP/base.env")" "SPCS_BASE=https://abc123-myorg-acct-x.snowflakecomputing.app"
grep -v '^EDGE_PUBLIC_URL=' "$TMP/ok.env" > "$TMP/noedge.env"; chmod 600 "$TMP/noedge.env"
dsp "deploy-spcs without EDGE_PUBLIC_URL" 0 "$TMP/noedge.env" --skip-validate
check "deploy-spcs skips the smoke test without an edge URL" "$(cat "$TMP/out")" "smoke test skipped: EDGE_PUBLIC_URL is unset"
mkenv "$TMP/kpc.env" "SLACK_AUTH_MODE=keypair-service" "SLACK_ALLOW_KEYPAIR=1" "SNOWFLAKE_USER=AGENTS_SLACK_KP" "SNOWFLAKE_PRIVATE_KEY=pem" \
  "SLACK_ALLOW_WRITEBACK=true" "SLACK_WRITEBACK_KINDS=postMessage,openUrl"
sf_reset
dsp "deploy-spcs --create (keypair-service, write-back)" 0 "$TMP/kpc.env" --create
cs="$(cat "$TMP/snow-last.sql" 2>/dev/null)"
check "create SQL sets the keypair user" "$cs" 'SNOWFLAKE_USER: "AGENTS_SLACK_KP"'
check "create SQL allows the keypair" "$cs" 'SLACK_ALLOW_KEYPAIR: "1"'
check "create SQL sets the write-back ceiling" "$cs" 'SLACK_ALLOW_WRITEBACK: "true"'
check "create SQL sets the write-back kinds" "$cs" 'SLACK_WRITEBACK_KINDS: "postMessage,openUrl"'
unset WORKER_MISSING

# create-app: config-token rotation (tooling.tokens.rotate), stubbed Slack API
mkenv "$TMP/rot.env" "SLACK_CONFIG_TOKEN=xoxe.xoxp-OLDACCESS" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-OLDREFRESH"
: > "$TMP/calls.log"; rm -f "$TMP/rotate.sent"
run "create-app rotates the config token, then creates the app" 0 "$TMP/rot.env" create-app.sh
ro="$(cat "$TMP/out")"; rc_calls="$(cat "$TMP/calls.log")"
check "create-app saved the rotated SLACK_CONFIG_TOKEN" "$(cat "$TMP/rot.env")" "SLACK_CONFIG_TOKEN=xoxe.xoxp-1-NEWACCESS"
check "create-app saved the rotated SLACK_CONFIG_REFRESH_TOKEN" "$(cat "$TMP/rot.env")" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-NEWREFRESH"
check "create-app called tooling.tokens.rotate" "$rc_calls" "https://slack.com/api/tooling.tokens.rotate"
check "create-app posted the old refresh token" "$(cat "$TMP/rotate.sent" 2>/dev/null)" "xoxe-1-OLDREFRESH"
check "create-app then called apps.manifest.create" "$rc_calls" "https://slack.com/api/apps.manifest.create"
check "create-app printed the app id" "$ro" "app_id: A0NEW"
for v in OLDREFRESH NEWREFRESH OLDACCESS NEWACCESS; do
  refute "create-app keeps $v out of argv" "$rc_calls" "$v"
  refute "create-app does not echo $v" "$ro" "$v"
done
perm="$(stat -f '%Lp' "$TMP/rot.env" 2>/dev/null || stat -c '%a' "$TMP/rot.env")"
expect_rc "create-app leaves .env at 600" 600 "$perm"
mkenv "$TMP/rotbad.env" "SLACK_CONFIG_TOKEN=xoxe.xoxp-OLDACCESS" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-OLDREFRESH"
rc=0; CURL_ROTATE='{"ok":false,"error":"invalid_refresh_token"}' ENV_FILE="$TMP/rotbad.env" PATH="$TMP/bin:$PATH" \
  bash "$S/create-app.sh" >"$TMP/out" 2>&1 || rc=$?
expect_rc "create-app falls back to the current token when rotation fails" 0 "$rc"
check "create-app warns about the failed rotation" "$(cat "$TMP/out")" "tooling.tokens.rotate failed"
check "create-app keeps the tokens on a failed rotation" "$(cat "$TMP/rotbad.env")" "SLACK_CONFIG_REFRESH_TOKEN=xoxe-1-OLDREFRESH"
mkenv "$TMP/norot.env" "SLACK_CONFIG_TOKEN=xoxe.xoxp-ONLY"; : > "$TMP/calls.log"
run "create-app without a refresh token" 0 "$TMP/norot.env" create-app.sh
refute "create-app does not rotate without a refresh token" "$(cat "$TMP/calls.log")" "tooling.tokens.rotate"

# teardown: --drop-ingress-policy through detach_and_drop_policy, role grants saved before the drop
tdx() { ENV_FILE="$TMP/ok.env" TEARDOWN_DIR="$TMP/teardown" PATH="$TMP/bin:$PATH" bash "$S/teardown.sh" --keep-worker "$@" >"$TMP/td.out" 2>&1; }
td_state() { sf_reset; rm -rf "$TMP/teardown"; touch "$TMP/sf/np_AGENTS_SLACK_INGRESS_POLICY" "$TMP/sf/role_AGENTS_SLACK_USER"; }
AGENT_GRANTS='[{"privilege":"USAGE","granted_on":"AGENT","name":"DB.SCH.AGENT"},{"privilege":"USAGE","granted_on":"WAREHOUSE","name":"WH"},{"privilege":"READ","granted_on":"SECRET","name":"AGENTS_SLACK_APP_DB.CONFIG.SLACK_BOT_TOKEN"}]'
td_state
rc=0; tdx plan || rc=$?
expect_rc "teardown plan (stateful)" 0 "$rc"
check "teardown plan keeps the ingress policy by default" "$(cat "$TMP/td.out")" "kept     network policy AGENTS_SLACK_INGRESS_POLICY"
check "teardown plan backs up the role first" "$(cat "$TMP/td.out")" "save its grants to"
rc=0; tdx plan --drop-ingress-policy || rc=$?
check "teardown plan --drop-ingress-policy lists the policy" "$(cat "$TMP/td.out")" "exists   network policy AGENTS_SLACK_INGRESS_POLICY"
td_state
rc=0; SNOW_GRANTS="$AGENT_GRANTS" tdx down --yes || rc=$?
expect_rc "teardown down without the flag" 0 "$rc"
[[ -e "$TMP/sf/np_AGENTS_SLACK_INGRESS_POLICY" ]] && echo "ok   teardown keeps the ingress policy without the flag" || { echo "FAIL teardown dropped the policy"; FAILS=$((FAILS+1)); }
[[ ! -e "$TMP/sf/role_AGENTS_SLACK_USER" ]] && echo "ok   teardown dropped the role" || { echo "FAIL role left"; FAILS=$((FAILS+1)); }
bk="$(cat "$TMP/teardown/AGENTS_SLACK_USER.sql" 2>/dev/null)"
check "teardown saved the agent grant" "$bk" "GRANT USAGE ON AGENT DB.SCH.AGENT TO ROLE AGENTS_SLACK_USER;"
check "teardown saved the warehouse grant" "$bk" "GRANT USAGE ON WAREHOUSE WH TO ROLE AGENTS_SLACK_USER;"
refute "teardown backup skips secret grants" "$bk" "SECRET"
check "teardown prints the replay command" "$(cat "$TMP/td.out")" "bash scripts/role-grants.sh replay --host slack"
td_state; SNOW_GRANTS_FAIL=1 tdx down --yes || true
[[ -e "$TMP/sf/role_AGENTS_SLACK_USER" ]] && echo "ok   teardown keeps the role when the backup fails" || { echo "FAIL role dropped without a backup"; FAILS=$((FAILS+1)); }
td_state; echo AGENTS_SLACK_E2E_USER > "$TMP/sf/attached"; echo AGENTS_SLACK_INGRESS_POLICY > "$TMP/sf/user_policy_AGENTS_SLACK_E2E_USER"
rc=0; tdx down --yes --drop-ingress-policy || rc=$?
expect_rc "teardown --drop-ingress-policy detaches our own user" 0 "$rc"
check "teardown unset the policy from AGENTS_SLACK_E2E_USER" "$(cat "$TMP/calls.log")" "ALTER USER AGENTS_SLACK_E2E_USER UNSET NETWORK_POLICY"
[[ ! -e "$TMP/sf/np_AGENTS_SLACK_INGRESS_POLICY" ]] && echo "ok   teardown dropped the ingress policy" || { echo "FAIL policy left"; FAILS=$((FAILS+1)); }
# A user whose own policy is different (Snowflake still names it) is never unset.
td_state; echo AGENTS_SLACK_E2E_USER > "$TMP/sf/attached"; echo AGENTS_SLACK_E2E_POLICY > "$TMP/sf/user_policy_AGENTS_SLACK_E2E_USER"
rc=0; tdx down --yes --drop-ingress-policy || rc=$?
expect_rc "teardown refuses to unset a user's different policy" 1 "$rc"
refute "teardown never unsets a different policy" "$(cat "$TMP/calls.log")" "UNSET NETWORK_POLICY"
[[ -e "$TMP/sf/np_AGENTS_SLACK_INGRESS_POLICY" ]] && echo "ok   teardown left the policy attached" || { echo "FAIL policy dropped"; FAILS=$((FAILS+1)); }
td_state; echo ALICE > "$TMP/sf/attached"; echo AGENTS_SLACK_INGRESS_POLICY > "$TMP/sf/user_policy_ALICE"
rc=0; tdx down --yes --drop-ingress-policy || rc=$?
expect_rc "teardown refuses a user outside AGENTS_SLACK_*" 1 "$rc"
refute "teardown never touches ALICE" "$(cat "$TMP/calls.log")" "ALTER USER ALICE"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
