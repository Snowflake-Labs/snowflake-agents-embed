#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax, and real script runs against snow/curl/wrangler/sf stubs.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/salesforce/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }

boot="$(cat "$S/bootstrap-snowflake.sql")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SFDC_APP_DB.PUBLIC.IMAGE_REPO"
check "service_spec image repo" "$(cat "$ROOT/apps/salesforce/service_spec.yml")" "/public/image_repo/agents-sfdc-app"
for f in validate-env deploy-edge set-edge-secrets smoke-test deploy-spcs deploy-sfdc setup-cert teardown fill-secrets lib/e2e-names lib/sf; do
  bash -n "$S/$f.sh" && echo "ok   syntax $f.sh" || { echo "FAIL syntax $f.sh"; FAILS=$((FAILS+1)); }
done
check "deploy-edge wrangler --name" "$(cat "$S/deploy-edge.sh")" 'wrangler deploy --name'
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

[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all ok"
