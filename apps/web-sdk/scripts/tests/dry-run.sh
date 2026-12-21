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
for f in validate-env deploy-edge set-edge-secrets smoke-test deploy-spcs dev-keygen create-oauth-integration teardown fill-secrets set-svc-network-policy \
         mint-svc-pat lib/e2e-names; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
done
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name'
check "deploy-edge assembles the SPA and SDK" "$(cat "$S/deploy-edge.sh")" 'npm run assemble'
check "set-edge-secrets wrangler secret put" "$(cat "$S/set-edge-secrets.sh")" 'wrangler secret put'
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
pat_w="$(cat "$S/mint-svc-pat.sh")"
check "mint-svc-pat wraps scripts/lib/pat.sh" "$pat_w" 'source "$ROOT/scripts/lib/pat.sh"'
check "  keeps the PAT name" "$pat_w" "PAT_NAME=AGENTS_WEBSDK_EDGE"
check "  ROLE_RESTRICTION role" "$pat_w" 'ROLE="AGENTS_WEBSDK_USER"'
pol_w="$(cat "$S/set-svc-network-policy.sh")"
check "set-svc-network-policy wraps scripts/lib/svc-policy.sh" "$pol_w" 'source "$ROOT/scripts/lib/svc-policy.sh"'
check "  defaults to the service user" "$pol_w" "DEFAULT_USER=AGENTS_WEBSDK_SVC"
check "  reads the service log" "$pol_w" "DEFAULT_SERVICE=AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK"
refute "dev-keygen does not append to .env" "$(cat "$S/dev-keygen.sh")" '>> "$ENV_FILE"'
check "dev-keygen writes through env_set" "$(cat "$S/dev-keygen.sh")" 'env_set "$ENV_FILE" WEB_SDK_JWT_PUBLIC_KEY'
check "set-edge-secrets writes through env_set" "$(cat "$S/set-edge-secrets.sh")" 'env_set "$ENV_FILE"'
for f in deploy-spcs fill-secrets smoke-test set-svc-network-policy; do
  refute "$f.sh calls snow only through snow_sql" "$(grep -v '^[[:space:]]*#' "$S/$f.sh")" "snow sql "
done
check "deploy-spcs exports CONN to the smoke test" "$(cat "$S/deploy-spcs.sh")" "export CONN"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
for tool in wrangler; do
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
  "SHOW USER PROGRAMMATIC ACCESS TOKENS"*) if [[ -f "$st/pat" ]]; then echo '[{"name":"AGENTS_WEBSDK_EDGE"}]'; else echo '[]'; fi ;;
  *"ADD PROGRAMMATIC ACCESS TOKEN"*) touch "$st/pat"; echo "[{\"token_name\":\"AGENTS_WEBSDK_EDGE\",\"token_secret\":\"$TOKEN\"}]" ;;
esac
exit 0
STUB
# curl answers the Cloudflare list, nothing else.
printf '#!/usr/bin/env bash\necho "[stub curl] $*" >> "%s/calls.log"\ncase "$*" in *cloudflare.com/ips-v4*) printf "173.245.48.0/20\\n103.21.244.0/22\\n" ;; esac\nexit 0\n' "$TMP" > "$TMP/bin/curl"
# npx fails (a missing Worker) with NPX_FAIL=1.
printf '#!/usr/bin/env bash\necho "[stub npx] $*" >> "%s/calls.log"\n[[ -z "${NPX_FAIL:-}" ]] || exit 1\nexit 0\n' "$TMP" > "$TMP/bin/npx"
# docker push prints a digest, as the registry does.
printf '#!/usr/bin/env bash\necho "[stub docker] $*" >> "%s/calls.log"\n[[ "$1" != push ]] || echo "latest: digest: sha256:%s size: 1"\nexit 0\n' "$TMP" "$(printf 'a%.0s' $(seq 1 64))" > "$TMP/bin/docker"
chmod +x "$TMP/bin/snow" "$TMP/bin/curl" "$TMP/bin/npx" "$TMP/bin/docker"
export SMOKE_WAIT_S=3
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
printed_key="$(grep -oE "RSA_PUBLIC_KEY = '[^']+'" <<<"$out")"
(( ${#printed_key} > 300 )) && echo "ok   dev-keygen --print pins a key" || { echo "FAIL dev-keygen --print printed no key"; FAILS=$((FAILS+1)); }
# create-oauth-integration renders the same integration from .env, plans by default and blocks the admin roles.
rc=0; out="$(ENV_FILE="$TMP/.env.kg" bash "$S/create-oauth-integration.sh" 2>&1)" || rc=$?
expect_rc "create-oauth-integration dry run" 0 "$rc"
check "  creates AGENTS_WEBSDK_EXTOAUTH" "$out" "CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_WEBSDK_EXTOAUTH"
check "  pins the .env key (same as dev-keygen --print)" "$out" "$printed_key"
check "  blocks the admin roles" "$out" "EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN', 'ORGADMIN', 'SECURITYADMIN')"
check "  maps sub to LOGIN_NAME" "$out" "EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'"
grep -qF -- "-----" <<<"$out" && { echo "FAIL create-oauth-integration kept the PEM armour"; FAILS=$((FAILS+1)); } || echo "ok   create-oauth-integration strips the PEM armour"
rc=0; out="$(ENV_FILE="$TMP/.env.kg" bash "$S/create-oauth-integration.sh" --update 2>&1)" || rc=$?
check "  --update ALTERs" "$out" "ALTER SECURITY INTEGRATION AGENTS_WEBSDK_EXTOAUTH SET"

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
cp "$TMP/.env" "$TMP/.env.ses"
rc=0; ENV_FILE="$TMP/.env.ses" bash "$S/set-edge-secrets.sh" >/dev/null 2>&1 || rc=$?
check "set-edge-secrets generates one EDGE_SESSION_SECRET" "$(grep -c '^EDGE_SESSION_SECRET=.\{32,\}' "$TMP/.env.ses")" "1"
check "  keeps .env at 0600" "$(stat -f '%Lp' "$TMP/.env.ses" 2>/dev/null || stat -c '%a' "$TMP/.env.ses")" "600"

# dev-keygen --force replaces the key line in place (env_set), never appends a second one
old="$(grep '^WEB_SDK_JWT_PUBLIC_KEY=' "$TMP/.env.kg")"
rc=0; ENV_FILE="$TMP/.env.kg" WEB_SDK_KEYS_DIR="$TMP/keys" bash "$S/dev-keygen.sh" --force >/dev/null 2>&1 || rc=$?
expect_rc "dev-keygen --force" 0 "$rc"
check "  leaves one WEB_SDK_JWT_PUBLIC_KEY line" "$(grep -c '^WEB_SDK_JWT_PUBLIC_KEY=' "$TMP/.env.kg")" "1"
[[ "$(grep '^WEB_SDK_JWT_PUBLIC_KEY=' "$TMP/.env.kg")" != "$old" ]] && echo "ok   dev-keygen --force writes the new key" \
  || { echo "FAIL dev-keygen --force kept the old key"; FAILS=$((FAILS+1)); }
check "  keeps .env at 0600" "$(stat -f '%Lp' "$TMP/.env.kg" 2>/dev/null || stat -c '%a' "$TMP/.env.kg")" "600"

# ---- stateful snow (SNOW_RICH=1) cases ----
reset_state() { rm -rf "$TMP/state"; mkdir -p "$TMP/state"; : > "$TMP/sql.log"; : > "$TMP/calls.log"; }
export SNOW_RICH=1

# mint-svc-pat.sh
sed 's/^SPCS_PAT=.*/SPCS_PAT=/' "$TMP/.env" > "$TMP/.env.mint"; chmod 600 "$TMP/.env.mint"
reset_state
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/mint-svc-pat.sh" 2>&1)" || rc=$?
expect_rc "mint-svc-pat refuses when SPCS_PAT is set" 1 "$rc"; check "  points to --replace" "$out" "--replace"
rc=0; out="$(ENV_FILE="$TMP/.env.mint" bash "$S/mint-svc-pat.sh" 2>&1)" || rc=$?
expect_rc "mint-svc-pat plans by default" 0 "$rc"
check "  restricts the PAT to the host role" "$out" "ALTER USER AGENTS_WEBSDK_SVC ADD PROGRAMMATIC ACCESS TOKEN AGENTS_WEBSDK_EDGE ROLE_RESTRICTION = 'AGENTS_WEBSDK_USER'"
[[ ! -s "$TMP/sql.log" ]] && echo "ok   mint-svc-pat plan runs no SQL" || { echo "FAIL mint-svc-pat plan ran SQL"; FAILS=$((FAILS+1)); }
rc=0; ENV_FILE="$TMP/.env.mint" bash "$S/mint-svc-pat.sh" --user ALICE >/dev/null 2>&1 || rc=$?
expect_rc "mint-svc-pat refuses a non-AGENTS_WEBSDK_ user" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env.mint" bash "$S/mint-svc-pat.sh" --apply 2>&1)" || rc=$?
expect_rc "mint-svc-pat --apply (stubbed snow)" 0 "$rc"
check "  writes SPCS_PAT" "$(grep -c "^SPCS_PAT=$SECRET\$" "$TMP/.env.mint")" "1"
check "  keeps .env at 0600" "$(stat -f '%Lp' "$TMP/.env.mint" 2>/dev/null || stat -c '%a' "$TMP/.env.mint")" "600"
no_secret "mint-svc-pat --apply" "$out"

# set-svc-network-policy.sh (wrapper)
reset_state
rc=0; ENV_FILE="$TMP/.env" bash "$S/set-svc-network-policy.sh" --user ALICE >/dev/null 2>&1 || rc=$?
expect_rc "set-svc-network-policy refuses a non-AGENTS_WEBSDK_ user" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/set-svc-network-policy.sh" 2>&1)" || rc=$?
expect_rc "set-svc-network-policy dry run" 0 "$rc"
check "  targets the service user" "$out" "ALTER USER AGENTS_WEBSDK_SVC SET NETWORK_POLICY = AGENTS_WEBSDK_INGRESS_POLICY"
check "  keeps the NAT range already on the policy" "$out" "'153.45.19.0/24'"
check "  reads the service log for refusals" "$out" "service log refusal from 153.45.19.7: candidate 153.45.19.0/24"
refute "  dry run changes nothing" "$(cat "$TMP/sql.log")" "ALTER USER"

# validate-env: VALIDATE_FOR=spcs-create
sed 's/^SPCS_BASE=.*/SPCS_BASE=/' "$TMP/.env.kg" > "$TMP/.env.nobase"; chmod 600 "$TMP/.env.nobase"
out="$(ENV_FILE="$TMP/.env.nobase" bash "$S/validate-env.sh" 2>&1 || true)"
check "validate-env needs SPCS_BASE" "$out" "FAIL  SPCS_BASE is missing"
out="$(VALIDATE_FOR=spcs-create ENV_FILE="$TMP/.env.nobase" bash "$S/validate-env.sh" 2>&1 || true)"
check "validate-env for deploy-spcs --create only warns" "$out" "warn  SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"

# deploy-spcs.sh --create: SPCS_BASE, smoke skip, CONN
INGRESS="https://abc123-org-acct.snowflakecomputing.app"
sed -e 's/^SPCS_BASE=.*/SPCS_BASE=/' -e 's/^WEB_SDK_EDGE_URL=.*/WEB_SDK_EDGE_URL=/' "$TMP/.env" > "$TMP/.env.create"
echo "SNOWFLAKE_CONNECTION=stubconn" >> "$TMP/.env.create"; chmod 600 "$TMP/.env.create"
reset_state
rc=0; out="$(ENV_FILE="$TMP/.env.create" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create (stubbed snow and docker)" 0 "$rc"
check "  writes the ingress URL to SPCS_BASE" "$(grep '^SPCS_BASE=' "$TMP/.env.create")" "SPCS_BASE=$INGRESS"
check "  skips the smoke test without an edge URL" "$out" "smoke test skipped: WEB_SDK_EDGE_URL is empty"
check "  uses SNOWFLAKE_CONNECTION from .env" "$(cat "$TMP/calls.log")" "sql -c stubconn"
check "  logs in to the registry on that connection" "$(cat "$TMP/calls.log")" "spcs image-registry login -c stubconn"
no_secret "deploy-spcs --create" "$out"
sed -e 's#^SPCS_BASE=.*#SPCS_BASE=https://old.snowflakecomputing.app#' -e 's#^WEB_SDK_EDGE_URL=.*#WEB_SDK_EDGE_URL=https://edge.example.dev#' \
  "$TMP/.env.create" > "$TMP/.env.create2"; chmod 600 "$TMP/.env.create2"
reset_state
rc=0; out="$(NPX_FAIL=1 ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" --create --no-build --skip-validate 2>&1)" || rc=$?
expect_rc "deploy-spcs --create with a different SPCS_BASE" 0 "$rc"
refute "  replaces the stale one" "$(grep '^SPCS_BASE=' "$TMP/.env.create2")" "SPCS_BASE=https://old.snowflakecomputing.app"
check "  skips the smoke test until the Worker exists" "$out" "the Worker agents-embed-web-sdk is not deployed yet"
reset_state
rc=0; out="$(NPX_FAIL=1 ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" --create --update-env --no-build --skip-validate 2>&1)" || rc=$?
check "deploy-spcs --create --update-env overwrites SPCS_BASE" "$(grep '^SPCS_BASE=' "$TMP/.env.create2")" "SPCS_BASE=$INGRESS"
reset_state
rc=0; out="$(ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" -c otherconn --create --no-build --skip-validate 2>&1)" || rc=$?
check "deploy-spcs runs the smoke test once the edge exists" "$out" "Smoke test"
check "  passes -c to the smoke test" "$(grep GET_SERVICE_STATUS "$TMP/calls.log" | tail -1)" "-c otherconn"
rc=0; ENV_FILE="$TMP/.env.create2" bash "$S/deploy-spcs.sh" --update-env --no-build --skip-validate >/dev/null 2>&1 || rc=$?
expect_rc "deploy-spcs --update-env needs --create" 1 "$rc"

# validate-env.sh --live runs the read-only Snowflake checks
reset_state
echo AGENTS_WEBSDK_INGRESS_POLICY > "$TMP/state/policy"; echo AGENTS_WEBSDK_SVC > "$TMP/state/attached"
echo '[{"privilege":"USAGE","granted_on":"SERVICE ROLE","name":"AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK.ALL_ENDPOINTS_USAGE"},{"privilege":"USAGE","granted_on":"AGENT","name":"DB.SCHEMA.AGENT"}]' > "$TMP/state/grants.json"
rc=0; out="$(ENV_FILE="$TMP/.env.fill" bash "$S/validate-env.sh" --live -c stubconn 2>&1)" || rc=$?
check "validate-env --live checks the account" "$out" "ok    snow connection is account EXAMPLE"
check "  the agent grant" "$out" "ok    AGENTS_WEBSDK_USER has USAGE on agent DB.SCHEMA.AGENT"
check "  the endpoint grant" "$out" "ok    AGENTS_WEBSDK_USER holds a service role on AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK"
check "  no secret grants" "$out" "ok    AGENTS_WEBSDK_USER holds no secret grants"
check "  the service user's policy" "$out" "ok    AGENTS_WEBSDK_SVC uses network policy AGENTS_WEBSDK_INGRESS_POLICY"
check "  on the -c connection" "$(cat "$TMP/calls.log")" "sql -c stubconn"
no_secret "validate-env --live" "$out"

# teardown.sh --drop-ingress-policy
reset_state
echo AGENTS_WEBSDK_INGRESS_POLICY > "$TMP/state/policy"; printf 'AGENTS_WEBSDK_DEMO_USER\nAGENTS_WEBSDK_SVC\n' > "$TMP/state/attached"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/teardown.sh" --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown --drop-ingress-policy plans without a mode" 0 "$rc"
check "  lists the policy" "$out" "exists   network policy AGENTS_WEBSDK_INGRESS_POLICY"
refute "  plan drops nothing" "$(cat "$TMP/sql.log")" "DROP NETWORK POLICY"
rc=0; ENV_FILE="$TMP/.env" bash "$S/teardown.sh" down --drop-ingress-policy >/dev/null 2>&1 || rc=$?
expect_rc "teardown down --drop-ingress-policy needs --yes" 1 "$rc"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown down --yes --drop-ingress-policy" 0 "$rc"
check "  unsets it from the demo user first" "$(cat "$TMP/sql.log")" "ALTER USER AGENTS_WEBSDK_DEMO_USER UNSET NETWORK_POLICY"
check "  and from the service user" "$(cat "$TMP/sql.log")" "ALTER USER AGENTS_WEBSDK_SVC UNSET NETWORK_POLICY"
[[ ! -f "$TMP/state/policy" ]] && echo "ok   teardown dropped the policy" || { echo "FAIL teardown left the policy"; FAILS=$((FAILS+1)); }
refute "  touches no service" "$(cat "$TMP/sql.log")" "DROP SERVICE"
reset_state
echo AGENTS_WEBSDK_INGRESS_POLICY > "$TMP/state/policy"; echo ALICE > "$TMP/state/attached"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/teardown.sh" down --yes --drop-ingress-policy 2>&1)" || rc=$?
expect_rc "teardown leaves a foreign user's policy and fails" 1 "$rc"
check "  names the user" "$out" "attached to user ALICE, which is not one of ours"
refute "  never unsets it" "$(cat "$TMP/sql.log")" "ALTER USER ALICE"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/teardown.sh" plan 2>&1)" || rc=$?
expect_rc "teardown needs a mode or --drop-ingress-policy" 1 "$rc"; check "  prints the usage" "$out" "usage: teardown.sh <embedder-jwt"
reset_state
echo AGENTS_WEBSDK_INGRESS_POLICY > "$TMP/state/policy"
rc=0; out="$(ENV_FILE="$TMP/.env" bash "$S/teardown.sh" pat plan 2>&1)" || rc=$?
refute "teardown without --drop-ingress-policy leaves the policy alone" "$out$(cat "$TMP/sql.log")" "NETWORK POLICIES"
unset SNOW_RICH

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
