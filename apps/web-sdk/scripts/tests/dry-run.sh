#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax, and real script runs against snow/curl/wrangler/docker stubs.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/web-sdk/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }
no_secret() { if grep -qF "$SECRET" <<<"$2"; then echo "FAIL $1 echoed a secret"; FAILS=$((FAILS+1)); else echo "ok   $1 never echoes secrets"; fi; }

boot="$(cat "$S/bootstrap-snowflake.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_WEBSDK_APP_DB.PUBLIC.IMAGE_REPO"
check "bootstrap has the CUSTOM External OAuth template" "$boot" "EXTERNAL_OAUTH_TYPE = CUSTOM"
check "service_spec image repo" "$(cat "$ROOT/apps/web-sdk/service_spec.yml")" "/public/image_repo/agents-websdk-app"
for f in validate-env deploy-edge set-edge-secrets smoke-test deploy-spcs dev-keygen teardown fill-secrets set-svc-network-policy lib/e2e-names; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
done
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name'
check "deploy-edge assembles the SPA and SDK" "$(cat "$S/deploy-edge.sh")" 'npm run assemble'
check "set-edge-secrets wrangler secret put" "$(cat "$S/set-edge-secrets.sh")" 'wrangler secret put'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'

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
WEB_SDK_AUTH_MODE=embedder-jwt
WEB_SDK_EDGE_URL=https://edge.example.dev
SPCS_BASE=https://svc.snowflakecomputing.app
SPCS_PAT=$SECRET
ALLOWED_EMBED_ORIGINS=https://portal.example.com
WEB_SDK_JWT_ISSUER=https://portal.example.com
WEB_SDK_JWT_AUDIENCE=https://acct-example.snowflakecomputing.com
SNOWFLAKE_AGENTS_ROLE=AGENTS_WEBSDK_USER
EDGE_SESSION_SECRET=
ENV
chmod 600 "$TMP/.env"
export PATH="$TMP/bin:$PATH"

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env fails without a JWT key" 1 "$rc"
check "  names WEB_SDK_JWT_PUBLIC_KEY" "$out" "WEB_SDK_JWT_PUBLIC_KEY"
no_secret validate-env "$out"

# dev-keygen writes a pair and the public key, prints SQL, and refuses to overwrite.
cp "$TMP/.env" "$TMP/.env.kg"
rc=0; out="$(ENV_FILE="$TMP/.env.kg" WEB_SDK_KEYS_DIR="$TMP/keys" bash "$S/dev-keygen.sh" 2>&1)" || rc=$?
expect_rc "dev-keygen writes a pair" 0 "$rc"
[[ -f "$TMP/keys/dev-embedder.pem" && "$(stat -f %Lp "$TMP/keys/dev-embedder.pem" 2>/dev/null || stat -c %a "$TMP/keys/dev-embedder.pem")" == 600 ]] \
  && echo "ok   private key is 0600" || { echo "FAIL private key missing or not 0600"; FAILS=$((FAILS+1)); }
check "  fills WEB_SDK_JWT_PUBLIC_KEY" "$(cat "$TMP/.env.kg")" 'WEB_SDK_JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n'
grep -qF "PRIVATE KEY" <<<"$out" && { echo "FAIL dev-keygen printed the private key"; FAILS=$((FAILS+1)); } || echo "ok   dev-keygen never prints the private key"
rc=0; ENV_FILE="$TMP/.env.kg" WEB_SDK_KEYS_DIR="$TMP/keys" bash "$S/dev-keygen.sh" >/dev/null 2>&1 || rc=$?
expect_rc "dev-keygen refuses to overwrite without --force" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env.kg" WEB_SDK_KEYS_DIR="$TMP/keys" bash "$S/dev-keygen.sh" --print 2>&1)" || rc=$?
expect_rc "dev-keygen --print" 0 "$rc"; check "  prints the integration" "$out" "EXTERNAL_OAUTH_ISSUER = 'https://portal.example.com'"
grep -qF -- "-----" <<<"$out" && { echo "FAIL --print kept the PEM armour"; FAILS=$((FAILS+1)); } || echo "ok   --print strips the PEM armour"

rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" 2>&1)" || rc=$?
no_secret set-edge-secrets "$out"

# validate-env: tenant origins must be a subset; ceiling kinds are closed.
cp "$TMP/.env.kg" "$TMP/.env.ten"
echo 'WEB_SDK_TENANTS={"acme":{"role":"ACME_R","agents":["DB.S.A"],"origins":["https://evil.example.com"]}}' >> "$TMP/.env.ten"
rc=0; out="$(ENV_FILE="$TMP/.env.ten" bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env refuses tenant origins outside ALLOWED_EMBED_ORIGINS" 1 "$rc"; check "  names the tenant" "$out" "acme"
cp "$TMP/.env.kg" "$TMP/.env.ceil"; echo 'WEB_SDK_ACTION_CEILING=setFilter,deleteEverything' >> "$TMP/.env.ceil"
rc=0; out="$(ENV_FILE="$TMP/.env.ceil" bash "$S/validate-env.sh" 2>&1)" || rc=$?
expect_rc "validate-env refuses an unknown ceiling kind" 1 "$rc"; check "  names the kind" "$out" "deleteEverything"

rc=0; bash "$S/teardown.sh" embedder-jwt down >/dev/null 2>&1 || rc=$?
[[ "$rc" != 0 ]] && echo "ok   teardown down refuses without --yes" || { echo "FAIL teardown down ran without --yes"; FAILS=$((FAILS+1)); }

# deploy-spcs --create
rc=0; out="$(SNOW_STUB_OUT='[{"name":"AGENTS_WEBSDK"}]' ENV_FILE="$TMP/.env" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create refuses an existing service" 1 "$rc"; check "  says it exists" "$out" "already exists"
rc=0; out="$(SNOW_STUB_OUT='[]' ENV_FILE="$TMP/.env" bash "$S/deploy-spcs.sh" --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs refuses a missing service without --create" 1 "$rc"; check "  points to --create" "$out" "deploy-spcs.sh --create"

# fill-secrets never prints values
cp "$TMP/.env" "$TMP/.env.fill"
printf 'DEFAULT_AGENT_FQN=DB.SCHEMA.AGENT\nSNOWFLAKE_PAT=%s\nWEB_SDK_SHARED_SECRET=%s\n' "$SECRET" "$SECRET" >> "$TMP/.env.fill"
rc=0; out="$(ENV_FILE="$TMP/.env.fill" bash "$S/fill-secrets.sh" 2>&1)" || rc=$?
expect_rc "fill-secrets dry run" 0 "$rc"; check "  lists keys" "$out" "set   DEFAULT_AGENT_FQN"
rc=0; out2="$(ENV_FILE="$TMP/.env.fill" bash "$S/fill-secrets.sh" --apply 2>&1)" || rc=$?
expect_rc "fill-secrets --apply (stubbed snow)" 0 "$rc"
no_secret fill-secrets "$out$out2"
sed 's/^WEB_SDK_AUTH_MODE=.*/WEB_SDK_AUTH_MODE=pat/' "$TMP/.env.fill" | sed '/^WEB_SDK_SHARED_SECRET=/d' > "$TMP/.env.pat"
echo 'WEB_SDK_SHARED_SECRET=short' >> "$TMP/.env.pat"
rc=0; ENV_FILE="$TMP/.env.pat" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses a short shared secret in pat mode" 1 "$rc"
cp "$TMP/.env.pat" "$TMP/.env.pat-ten"; echo 'WEB_SDK_TENANTS={"acme":{"role":"ACME_R","agents":["DB.S.A"]}}' >> "$TMP/.env.pat-ten"
sed -i '' "s/^WEB_SDK_SHARED_SECRET=.*/WEB_SDK_SHARED_SECRET=$SECRET/" "$TMP/.env.pat-ten" 2>/dev/null \
  || sed -i "s/^WEB_SDK_SHARED_SECRET=.*/WEB_SDK_SHARED_SECRET=$SECRET/" "$TMP/.env.pat-ten"
rc=0; ENV_FILE="$TMP/.env.pat-ten" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses WEB_SDK_TENANTS in a service mode" 1 "$rc"
printf 'DEFAULT_AGENT_FQN=A.B.C\nWEB_SDK_EDGE_URL=https://edge.example.dev\nWEB_SDK_AUTH_MODE=embedder-jwt\nSNOWFLAKE_ACCOUNT_NAME=a$$b\n' > "$TMP/.env.dollar"
rc=0; ENV_FILE="$TMP/.env.dollar" bash "$S/fill-secrets.sh" >/dev/null 2>&1 || rc=$?
expect_rc "fill-secrets refuses a value containing \$\$" 1 "$rc"

# e2e guards
rc=0; out="$(bash -c 'ROOT="$1"; source "$1/scripts/lib/log.sh"; source "$1/scripts/lib/guard.sh"; source "$1/apps/web-sdk/scripts/lib/e2e-names.sh"
  MODE_ARG=pat; derive_e2e_names; require_not_protected AGENTS_WEBSDK' _ "$ROOT" 2>&1)" || rc=$?
expect_rc "guard refuses the shared service name" 1 "$rc"; check "  says protected" "$out" "protected"
rc=0; bash "$S/teardown.sh" pat plan --run 'bad;id' >/dev/null 2>&1 || rc=$?
[[ "$rc" != 0 ]] && echo "ok   teardown refuses a bad run id" || { echo "FAIL teardown accepted a bad run id"; FAILS=$((FAILS+1)); }

# set-edge-secrets network flags
: > "$TMP/calls.log"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" --privatelink 2>&1)" || rc=$?
check "set-edge-secrets --privatelink targets the privatelink env" "$(cat "$TMP/calls.log")" "--env privatelink"
rc=0; ENV_FILE="$TMP/.env" bash "$S/set-edge-secrets.sh" --bogus >/dev/null 2>&1 || rc=$?
expect_rc "set-edge-secrets rejects an unknown flag" 1 "$rc"

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
