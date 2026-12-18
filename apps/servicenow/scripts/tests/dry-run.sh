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
         teardown fill-secrets set-svc-network-policy lib/e2e-names lib/sn; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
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
# snow prints $SNOW_STUB_OUT (e.g. a SHOW result) when set.
printf '#!/usr/bin/env bash\necho "[stub snow] $*" >> "%s/calls.log"\n[[ -z "${SNOW_STUB_OUT:-}" ]] || echo "$SNOW_STUB_OUT"\nexit 0\n' "$TMP" > "$TMP/bin/snow"
chmod +x "$TMP/bin/snow"
SECRET="s3cr3t-$$-DO-NOT-ECHO-0123456789abcdef0123"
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

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
