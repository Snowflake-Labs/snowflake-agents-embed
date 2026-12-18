#!/usr/bin/env bash
# Offline checks: SQL/spec strings, script syntax and real script runs against temp env files. Nothing live: no network,
# no Snowflake, Cloudflare or SAP call; every file a script writes lives in a temp dir.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
S="$ROOT/apps/sap/scripts"
FAILS=0
check() { if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi; }
refute() { if grep -qF -- "$3" <<<"$2"; then echo "FAIL $1: found \"$3\""; FAILS=$((FAILS+1)); else echo "ok   $1"; fi; }
expect_rc() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: rc $3 (want $2)"; FAILS=$((FAILS+1)); fi; }

# --- static ---
boot="$(cat "$S/bootstrap-snowflake.sql")"
spec="$(cat "$ROOT/apps/sap/service_spec.yml")"
names="$(cat "$S/names.sh")"
check "bootstrap uses IMAGE_REPO" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_SAP_APP_DB.PUBLIC.IMAGE_REPO"
for r in "ROLE IF NOT EXISTS AGENTS_SAP_USER" "USER IF NOT EXISTS AGENTS_SAP_SVC" "COMPUTE POOL IF NOT EXISTS AGENTS_SAP_APP_POOL" \
         "EXTERNAL ACCESS INTEGRATION IF NOT EXISTS AGENTS_SAP_EAI"; do
  check "bootstrap CREATE $r" "$boot" "CREATE $r"
done
refute "bootstrap has no leftover host" "$boot" "ATLASSIAN"
refute "bootstrap has no state table (the server keeps no state)" "$boot" "STATE"
check "service_spec image repo" "$spec" "/public/image_repo/agents-sap-app"
check "service_spec ceiling kinds" "$spec" "SAP_WRITEBACK_KINDS: openApp,openUrl,setFilter,addNote,updateField,createDraft"
check "service_spec ceiling is off by default" "$spec" 'SAP_ALLOW_WRITEBACK: "false"'
check "service_spec maps ALLOWED_ORIGINS to ALLOWED_ORIGIN" "$spec" "envVarName: ALLOWED_ORIGIN"
refute "service_spec holds no literal credential" "$spec" "secret_string: "
for obj in $(grep -oE 'AGENTS_SAP_APP_DB\.CONFIG\.[A-Z_]+' <<<"$spec" | sort -u); do
  check "bootstrap creates $obj" "$boot" "CREATE SECRET IF NOT EXISTS $obj"
done
check "names.sh service" "$names" 'SAP_SERVICE="${SAP_DB}.PUBLIC.AGENTS_SAP"'
check "names.sh integration name" "$names" "SAP_OAUTH_INT=SAP_EDGE_OAUTH"
kinds="$(sed -n '/export const WRITEBACK_KINDS/,/\]/p' "$ROOT/packages/sap-server/src/config.ts" | grep -oE "'[A-Za-z]+'" | tr -d "'" | paste -sd, -)"
check "names.sh kinds match the server" "$names" "SAP_WRITEBACK_KINDS_ALL=\"$kinds\""
check "deploy-spcs honours IMAGE_TAG" "$(cat "$S/deploy-spcs.sh")" 'IMAGE_TAG="${IMAGE_TAG:-latest}"'
for f in "$S"/*.sh "$S"/tests/*.sh; do
  if bash -n "$f"; then echo "ok   syntax ${f#"$S"/}"; else echo "FAIL syntax ${f#"$S"/}"; FAILS=$((FAILS+1)); fi
done
for f in deploy-abap deploy-spcs deploy-edge set-edge-secrets fill-secrets setup-pse teardown; do
  check "$f.sh uses set -euo pipefail" "$(cat "$S/$f.sh")" "set -euo pipefail"
done
td="$(cat "$S/teardown.sh")"
check "teardown removes ABAP objects only behind --abap" "$td" "--abap) DO_ABAP=1"
check "teardown refuses users outside SFA_E2E_*" "$td" "SFA_E2E_*"
check "teardown refuses roles outside ZSFAGENTS_*" "$td" "ZSFAGENTS_*"
check "teardown needs --yes for down" "$td" "re-run with --yes"

# --- real runs against a temp env (no network) ---
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ENVF="$T/.env"
cat > "$ENVF" <<ENV
SNOWFLAKE_ACCOUNT=acme-test
SAP_AUTH_MODE=external-oauth
SAP_BASE_URL=https://s4h.sap.example:44300
SAP_CLIENT=100
SAP_SID=S4H
SAP_EDGE_URL=https://edge.example
SPCS_BASE=https://spcs.example
SPCS_PAT=pat-not-a-secret
ALLOWED_ORIGIN=https://s4h.sap.example:44300
SAP_JWT_AUDIENCE=https://edge.example
SAP_USER_MAP={"S4H/100/ALICE":"ALICE_SF"}
SAP_DEPLOY_USER=DEPLOYER
SAP_DEPLOY_PASSWORD=not-a-secret
SAP_ABAP_PACKAGE=\$ZSFAGENTS
DEFAULT_AGENT_FQN=DB.SCH.AGENT
ENV
chmod 600 "$ENVF"

out="$(ENV_FILE="$ENVF" bash "$S/validate-env.sh" 2>&1 || true)"
check "validate-env flags a missing SAP_JWT_ISSUERS" "$out" "SAP_JWT_ISSUERS is empty"
check "validate-env accepts the SAP system keys" "$out" "ok    SAP_SID"
refute "validate-env never prints a secret" "$out" "pat-not-a-secret"
refute "validate-env never prints the deploy password" "$out" "not-a-secret-pw"

out="$(ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --generate-only 2>&1)"; rc=$?
expect_rc "set-edge-secrets --generate-only" 0 "$rc"
check "generated EDGE_SESSION_SECRET" "$out" "generated EDGE_SESSION_SECRET"
check "generated the issuer key" "$out" "generated issuer key"
refute "set-edge-secrets echoes no key" "$out" "BEGIN PRIVATE KEY"
check "keys saved to the env file" "$(grep -c '^SAP_OAUTH_PRIVATE_KEY=' "$ENVF")" "1"
[[ "$(stat -f '%Lp' "$ENVF" 2>/dev/null || stat -c '%a' "$ENVF")" == 600 ]] && echo "ok   env file stays 0600" || { echo "FAIL env file mode"; FAILS=$((FAILS+1)); }
out="$(ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --print-public-key 2>&1)"; rc=$?
expect_rc "set-edge-secrets --print-public-key" 0 "$rc"
check "prints a public key" "$out" "BEGIN PUBLIC KEY"
refute "prints no private key" "$out" "PRIVATE KEY"

out="$(ENV_FILE="$ENVF" bash "$S/fill-secrets.sh" 2>&1 || true)"
check "fill-secrets dry run lists the keys" "$out" "set   DEFAULT_AGENT_FQN"
check "fill-secrets dry run writes nothing" "$out" "dry run"
refute "fill-secrets shows no value" "$out" "DB.SCH.AGENT"

out="$(ENV_FILE="$ENVF" TEST_ENV="$T/absent" bash "$S/deploy-abap.sh" --create --e2e-users --dry-run 2>&1 || true)"
check "deploy-abap needs .env.test for --e2e-users" "$out" "--e2e-users needs"
out="$(ENV_FILE="$ENVF" bash "$S/deploy-abap.sh" --create --dry-run 2>&1)"; rc=$?
expect_rc "deploy-abap --dry-run" 0 "$rc"
check "deploy-abap plans the ICF node" "$out" "ICF node /sap/bc/zsfagents"
check "deploy-abap names the package" "$out" 'package $ZSFAGENTS on client 100'

set +e
bash "$S/teardown.sh" down >/dev/null 2>&1; expect_rc "teardown down without --yes is refused" 1 "$?"
bash "$S/deploy-abap.sh" --bogus >/dev/null 2>&1; expect_rc "deploy-abap rejects an unknown flag" 1 "$?"
ENV_FILE="$ENVF" bash "$S/set-edge-secrets.sh" --bogus >/dev/null 2>&1; expect_rc "set-edge-secrets rejects an unknown flag" 1 "$?"
set -e

echo
[[ "$FAILS" == 0 ]] && { echo "all checks passed"; exit 0; }
echo "$FAILS check(s) failed"; exit 1
