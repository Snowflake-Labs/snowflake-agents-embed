#!/usr/bin/env bash
# Rebuild & roll the Power BI SPCS server container onto the new image digest.
#   deploy-spcs.sh [--create] [--update] [--update-env] [--no-build] [-c <conn>] [--skip-validate]
#   --create      first install: push, render apps/powerbi/service_spec.yml with POWERBI_AUTH_MODE from .env and
#                 CREATE SERVICE as SYSADMIN (refuses an existing service), grant the endpoint role, wait for READY
#                 and write the ingress URL to SPCS_BASE when it is empty
#   --update      reapply apps/powerbi/service_spec.yml (digest-pinned) instead of the service's current spec
#   --update-env  overwrite a different SPCS_BASE with the live ingress URL
# Without --create the service must already exist. It does not run the smoke test (smoke-test.sh checks the edge).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

SERVICE="${SERVICE:-AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI}"
LOCAL_IMAGE="${LOCAL_IMAGE:-agents-powerbi:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$REPO_ROOT/scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; UPDATE_SPEC=0; CREATE=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    --update)        UPDATE_SPEC=1; shift ;;
    --create)        CREATE=1; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    -h|--help)       sed -n '2,9p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1
(( CREATE && UPDATE_SPEC )) && die "--create already renders service_spec.yml; drop --update"

cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/powerbi/.env}"

if (( VALIDATE )); then
  step "Validating apps/powerbi/.env"
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/powerbi/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/env-write.sh"
# snow_sql / snow_registry_login: -c, else SNOWFLAKE_CONNECTION from the .env, else the snow default connection.
source "${REPO_ROOT}/scripts/lib/snow.sh"
SNOWFLAKE_ACCOUNT_VAL="$(envval SNOWFLAKE_ACCOUNT)"

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

# Checked before the build so a wrong flag costs nothing.
step "Checking $SERVICE"
service_exists() {
  snow_sql --format json -q "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${SERVICE%.*}" 2>/dev/null \
    | grep -qi -- "\"${SERVICE##*.}\""
}
AUTH_MODE="$(envval POWERBI_AUTH_MODE)"; AUTH_MODE="${AUTH_MODE:-entra-sso}"
if (( CREATE )); then
  service_exists && die "$SERVICE already exists. Drop --create to roll it onto a new image."
  case "$AUTH_MODE" in
    entra-sso|pat|local-pat) ;;
    *) die "POWERBI_AUTH_MODE=${AUTH_MODE} in $ENV_FILE (expected entra-sso, pat or local-pat)" ;;
  esac
  [[ -n "$SNOWFLAKE_ACCOUNT_VAL" ]] || die "SNOWFLAKE_ACCOUNT is not set (needed to render service_spec.yml)"
else
  service_exists || die "$SERVICE does not exist (or snow cannot see it). First install: deploy-spcs.sh --create (after fill-dev-secrets.sh)."
fi

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/powerbi/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Resolving IMAGE_REPO_URL"
IMAGE_REPO_URL="$(
  snow_sql --format json -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_POWERBI_DB.PUBLIC" \
    | python3 -c '
import json, sys
rows = json.load(sys.stdin)
if isinstance(rows, dict):
    rows = [rows]
matches = [r for r in rows if str(r.get("name", "")).upper() == "POWERBI_IMAGE_REPO"]
if not matches:
    sys.exit("POWERBI_IMAGE_REPO not found")
print(matches[0]["repository_url"].strip())
'
)"
REGISTRY_IMAGE="${IMAGE_REPO_URL}/agents-powerbi"

step "Logging in to the Snowflake image registry"
snow_registry_login

SHA="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
STAMP="$(date +%Y%m%d-%H%M%S)"
TRACE_TAG="deploy-${SHA}-${STAMP}"
step "Pushing $REGISTRY_IMAGE (:latest and :$TRACE_TAG)"
docker tag "$LOCAL_IMAGE" "$REGISTRY_IMAGE:latest"
docker tag "$LOCAL_IMAGE" "$REGISTRY_IMAGE:$TRACE_TAG"
docker push "$REGISTRY_IMAGE:$TRACE_TAG" >/dev/null
PUSH_OUT="$(docker push "$REGISTRY_IMAGE:latest")"
echo "$PUSH_OUT" | tail -1
NEW_DIGEST="$(echo "$PUSH_OUT" | grep -oE 'sha256:[0-9a-f]{64}' | tail -1)"
[[ -n "$NEW_DIGEST" ]] || die "could not determine pushed image digest"
info "New digest: $NEW_DIGEST"

SPEC_FILE="$(mktemp -t agents_powerbi_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_powerbi_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT
SRC_SPEC="$REPO_ROOT/apps/powerbi/service_spec.yml"

if (( CREATE )); then
  step "Creating $SERVICE (SYSADMIN, POWERBI_AUTH_MODE=${AUTH_MODE})"
  # service_spec.yml is the production (entra-sso) spec. pat/local-pat also mount the SNOWFLAKE_PAT secret
  # (fill-dev-secrets.sh) and set ALLOW_INSECURE_AUTH_MODE, which those modes need.
  SPEC_IN="$SRC_SPEC" ACCOUNT="$SNOWFLAKE_ACCOUNT_VAL" AUTH_MODE="$AUTH_MODE" python3 - > "$SPEC_FILE" <<'PY' \
    || die "could not render service_spec.yml"
import os, re, sys
e = os.environ
lines = open(e["SPEC_IN"]).read().splitlines()
while lines and (lines[0].startswith("#") or not lines[0].strip()):
    lines.pop(0)
spec = "\n".join(lines) + "\n"
spec = spec.replace("<your-account>", e["ACCOUNT"])
spec = re.sub(r"(POWERBI_AUTH_MODE: ).*", lambda m: m.group(1) + e["AUTH_MODE"], spec, count=1)
if e["AUTH_MODE"] in ("pat", "local-pat"):
    spec = spec.replace("      env:\n", '      env:\n        ALLOW_INSECURE_AUTH_MODE: "1"\n', 1)
    spec = spec.replace("      secrets:\n", "      secrets:\n"
        "        - snowflakeSecret:\n"
        "            objectName: AGENTS_POWERBI_DB.CONFIG.SNOWFLAKE_PAT\n"
        "          secretKeyRef: secret_string\n"
        "          envVarName: SNOWFLAKE_PAT\n", 1)
if re.search(r"<[a-z-]+>|REPLACE", spec):
    sys.exit("service_spec.yml still has placeholders")
sys.stdout.write(spec)
PY
  {
    printf 'USE ROLE SYSADMIN;\n'
    printf 'CREATE SERVICE %s\n  IN COMPUTE POOL AGENTS_POWERBI_POOL\n' "$SERVICE"
    printf '  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_POWERBI_EAI)\n  MIN_INSTANCES = 1 MAX_INSTANCES = 1\n'
    printf '  FROM SPECIFICATION $$\n%s$$;\n' "$(cat "$SPEC_FILE")"
    # The edge's PAT is restricted to AGENTS_POWERBI_USER, which needs the endpoint role to pass SPCS ingress.
    printf 'GRANT SERVICE ROLE %s!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_POWERBI_USER;\n' "$SERVICE"
    printf 'GRANT SERVICE ROLE %s!ALL_ENDPOINTS_USAGE TO USER AGENTS_POWERBI_SVC;\n' "$SERVICE"
  } > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "CREATE SERVICE failed (output above)"
  info "Service created from :latest; the next deploy-spcs.sh run pins the digest."
else
  step "Rolling $SERVICE onto the new digest"
  if (( UPDATE_SPEC )); then
    [[ -n "$SNOWFLAKE_ACCOUNT_VAL" ]] || die "SNOWFLAKE_ACCOUNT is not set (needed to render service_spec.yml)"
    sed -e "s#<your-account>#${SNOWFLAKE_ACCOUNT_VAL}#" \
        -e "s#\(agents-powerbi\):latest#\1@${NEW_DIGEST}#" "$SRC_SPEC" > "$SPEC_FILE"
    grep -qE '<[a-z-]+>|REPLACE' "$SPEC_FILE" && die "service_spec.yml still has placeholders"
  else
    snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
      | SPEC_OUT="$SPEC_FILE" NEW_DIGEST="$NEW_DIGEST" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
spec = d[0]['spec']
new = os.environ['NEW_DIGEST']
if '@sha256:' in spec:
    spec = re.sub(r'@sha256:[0-9a-f]+', '@' + new, spec)
else:
    spec = re.sub(r'(image:\\s*\"[^\"]+\")', r'\\1\\n    sha256: \"@' + new + '\"', spec, count=1)
spec = spec.lstrip()
if spec.startswith('---'):
    spec = spec.split('\\n', 1)[1]
open(os.environ['SPEC_OUT'], 'w').write(spec)
print('digest pinned in spec:', new, file=sys.stderr)
"
  fi

  grep -q "@$NEW_DIGEST" "$SPEC_FILE" || die "digest swap failed — aborting before ALTER"
  printf 'ALTER SERVICE %s FROM SPECIFICATION $$\n%s$$;\n' "$SERVICE" "$(cat "$SPEC_FILE")" > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "ALTER SERVICE failed (output above)"
  info "Spec reapplied."
fi

step "Waiting for $SERVICE to become READY (timeout ${READY_TIMEOUT_SECS}s)"
deadline=$(( $(date +%s) + READY_TIMEOUT_SECS ))
while :; do
  status="$(snow_sql --format json -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$SERVICE')" 2>/dev/null \
    | python3 -c "import sys,json;d=json.load(sys.stdin);r=json.loads(list(d[0].values())[0])[0];print(r['status'],'|',r.get('message',''),'| restarts=',r.get('restartCount'),'| start=',r.get('startTime'))" 2>/dev/null || echo "UNKNOWN")"
  echo "  $status"
  [[ "$status" == READY* ]] && break
  if (( $(date +%s) > deadline )); then die "service did not reach READY within ${READY_TIMEOUT_SECS}s"; fi
  sleep 8
done

step "Done — $SERVICE is running the new image (digest $NEW_DIGEST, tag $TRACE_TAG)"

# Ingress URL into SPCS_BASE: written when empty on --create, overwritten only with --update-env.
if (( CREATE || UPDATE_ENV )); then
  step "Reading the ingress URL"
  ingress=""
  wait_until=$(( $(date +%s) + ${INGRESS_TIMEOUT_SECS:-120} ))
  while :; do
    ingress="$(snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE $SERVICE" 2>/dev/null \
      | python3 -c "import sys,json;print(next((r['ingress_url'] for r in json.load(sys.stdin) if r.get('ingress_url')),''))" 2>/dev/null || true)"
    [[ -n "$ingress" && "$ingress" != *provisioning* && "$ingress" != *' '* ]] && break
    if (( $(date +%s) > wait_until )); then ingress=""; break; fi
    sleep 10
  done
  if [[ -z "$ingress" ]]; then
    warn "ingress URL not ready yet: run SHOW ENDPOINTS IN SERVICE $SERVICE later and set SPCS_BASE (or re-run with --no-build --update-env)"
  else
    want="https://${ingress}"; cur="$(envval SPCS_BASE)"
    info "ingress: ${want}"
    if [[ "$cur" == "$want" ]]; then info "SPCS_BASE already ${want}"
    elif [[ -z "$cur" || "$UPDATE_ENV" == 1 ]]; then
      ENV_SET_VAL="$want" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE to $ENV_FILE"
      info "wrote SPCS_BASE to apps/powerbi/.env; push it to the edge with set-edge-secrets.sh"
    else
      die "SPCS_BASE in apps/powerbi/.env is ${cur}, but the service ingress is ${want}; left it (re-run with --no-build --update-env to overwrite). The service itself is fine."
    fi
  fi
fi
