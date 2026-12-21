#!/usr/bin/env bash
# Rebuild and redeploy the SAP SPCS server container. Pins the image digest.
#   deploy-spcs.sh [--create] [--no-build] [--update-env] [-c <conn>] [--skip-validate]
#   --create      first deploy: render service_spec.yml from .env and CREATE SERVICE (as SYSADMIN), then grant the endpoint
#                 to AGENTS_SAP_USER. Refuses an existing service. A missing SPCS_BASE is only a warning: the script writes
#                 the new ingress URL to .env.
#   --update-env  replace an SPCS_BASE in .env that differs from the service's ingress URL (default: refuse and say so)
# A roll grants the endpoint again (idempotent). Every run ends with smoke-test.sh, skipped while SAP_EDGE_URL is empty or
# the edge is not deployed yet.
# snow uses -c, else SNOWFLAKE_CONNECTION from .env (SAP may live in another account), else the default connection; the
# smoke test gets the same one.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-sap-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"
source "$(dirname "${BASH_SOURCE[0]}")/names.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; CREATE=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="$2"; shift 2 ;;
    --create)        CREATE=1; shift ;;
    --no-build)      DO_BUILD=0; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    -h|--help)       sed -n '2,11p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/sap/.env}"
SERVICE="${SERVICE:-$SAP_SERVICE}"
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
INGRESS_TIMEOUT_SECS="${INGRESS_TIMEOUT_SECS:-180}"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  # --create runs before the service (and so its ingress URL) and the ABAP key exist: SPCS_BASE and SAP_JWT_ISSUERS
  # are warnings there.
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/sap/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/env-write.sh"
source "${REPO_ROOT}/scripts/lib/preflight.sh"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

# Checked before the build so a wrong flag costs nothing.
step "Checking $SERVICE"
service_exists() {
  snow_sql --format json -q "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${SERVICE%.*}" \
    | grep -qi -- "\"${SERVICE##*.}\""
}
# Settings that live in the spec env: validated for --create and re-applied by a roll.
AUTH_MODE="$(envval SAP_AUTH_MODE)"; AUTH_MODE="${AUTH_MODE:-external-oauth}"
case "$AUTH_MODE" in
  external-oauth|pat|keypair-service) ;;
  *) die "SAP_AUTH_MODE=${AUTH_MODE:-<empty>} in $ENV_FILE (expected external-oauth, pat or keypair-service)" ;;
esac
[[ -n "$(envval SNOWFLAKE_ACCOUNT)" ]] || die "SNOWFLAKE_ACCOUNT is empty in $ENV_FILE"
[[ "$AUTH_MODE" != keypair-service || -n "$(envval SNOWFLAKE_USER)" ]] || die "keypair-service needs SNOWFLAKE_USER in $ENV_FILE"
WRITEBACK="$(envval SAP_ALLOW_WRITEBACK)"; WRITEBACK="${WRITEBACK:-false}"
case "$WRITEBACK" in true|false) ;; *) die "SAP_ALLOW_WRITEBACK=$WRITEBACK (expected true or false)" ;; esac
KINDS="$(envval SAP_WRITEBACK_KINDS | tr -d ' ')"
IFS=',' read -ra _kinds <<<"$KINDS"
for k in ${_kinds[@]+"${_kinds[@]}"}; do
  [[ ",$SAP_WRITEBACK_KINDS_ALL," == *",$k,"* ]] || die "SAP_WRITEBACK_KINDS has unknown kind \"$k\" (expected $SAP_WRITEBACK_KINDS_ALL)"
done
RECORD="$(envval SAP_ALLOW_RECORD_CONTEXT)"; RECORD="${RECORD:-true}"
case "$RECORD" in true|false) ;; *) die "SAP_ALLOW_RECORD_CONTEXT=$RECORD (expected true or false)" ;; esac
if (( CREATE )); then
  service_exists && die "$SERVICE already exists. Drop --create to roll it onto a new image."
else
  service_exists || die "$SERVICE does not exist. First deploy: deploy-spcs.sh --create (after fill-secrets.sh --apply)."
fi

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/sap/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Resolving IMAGE_REPO"
IMAGE_REPO="$(
  snow_sql --format json -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_SAP_APP_DB.PUBLIC" \
    | python3 -c '
import json, sys
rows = json.load(sys.stdin)
if isinstance(rows, dict):
    rows = [rows]
matches = [r for r in rows if str(r.get("name", "")).upper() == "IMAGE_REPO"]
if not matches:
    sys.exit("IMAGE_REPO not found")
print(matches[0]["repository_url"].strip())
'
)"
REGISTRY_IMAGE="${IMAGE_REPO}/agents-sap-app"

step "Logging in to the Snowflake image registry"
snow_registry_login

SHA="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
STAMP="$(date +%Y%m%d-%H%M%S)"
TRACE_TAG="deploy-${SHA}-${STAMP}"
step "Pushing $REGISTRY_IMAGE (:$IMAGE_TAG and :$TRACE_TAG)"
docker tag "$LOCAL_IMAGE" "$REGISTRY_IMAGE:$IMAGE_TAG"
docker tag "$LOCAL_IMAGE" "$REGISTRY_IMAGE:$TRACE_TAG"
docker push "$REGISTRY_IMAGE:$TRACE_TAG" >/dev/null
PUSH_OUT="$(docker push "$REGISTRY_IMAGE:$IMAGE_TAG")"
echo "$PUSH_OUT" | tail -1
NEW_DIGEST="$(echo "$PUSH_OUT" | grep -oE 'sha256:[0-9a-f]{64}' | tail -1)"
[[ -n "$NEW_DIGEST" ]] || die "could not determine pushed image digest"
info "New digest: $NEW_DIGEST (secrets schema $SECRET_SCHEMA)"

SPEC_FILE="$(mktemp -t agents_sap_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_sap_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

if (( CREATE )); then
  step "Creating $SERVICE ($AUTH_MODE, secrets schema $SECRET_SCHEMA)"
  SPEC_IN="$REPO_ROOT/apps/sap/service_spec.yml" SPEC_OUT="$SPEC_FILE" IMAGE_TAG="$IMAGE_TAG" \
  SECRET_SCHEMA="$SECRET_SCHEMA" AUTH_MODE="$AUTH_MODE" ACCOUNT="$(envval SNOWFLAKE_ACCOUNT)" \
  KP_USER="$(envval SNOWFLAKE_USER)" WRITEBACK="$WRITEBACK" KINDS="$KINDS" RECORD="$RECORD" python3 - <<'PYSPEC' || die "could not render service_spec.yml"
import os, re
e = os.environ
lines = open(e['SPEC_IN']).read().splitlines()
while lines and (lines[0].startswith('#') or not lines[0].strip()):
    lines.pop(0)
spec = '\n'.join(lines) + '\n'
q = lambda v: '"' + v.replace('\\', '\\\\').replace('"', '\\"') + '"'
spec = spec.replace('<your-account>', q(e['ACCOUNT']))
spec = re.sub(r'(SAP_AUTH_MODE: ).*', lambda m: m.group(1) + e['AUTH_MODE'], spec, count=1)
def setenv(key, value):
    global spec
    spec, n = re.subn(r'(\n        %s: ).*' % key, lambda m: m.group(1) + q(value), spec, count=1)
    if n != 1:
        raise SystemExit('service_spec.yml has no %s env line' % key)
setenv('SAP_ALLOW_WRITEBACK', e['WRITEBACK'])
setenv('SAP_WRITEBACK_KINDS', e['KINDS'])
setenv('SAP_ALLOW_RECORD_CONTEXT', e['RECORD'])
spec = spec.replace('AGENTS_SAP_APP_DB.CONFIG.', 'AGENTS_SAP_APP_DB.%s.' % e['SECRET_SCHEMA'])
spec = re.sub(r'(agents-sap-app):latest', lambda m: m.group(1) + ':' + e['IMAGE_TAG'], spec, count=1)
if e['AUTH_MODE'] == 'keypair-service':
    spec = spec.replace('      env:\n', '      env:\n        SAP_ALLOW_KEYPAIR: "1"\n        SNOWFLAKE_USER: %s\n' % q(e['KP_USER']), 1)
if '<' in spec and re.search(r'<[a-z-]+>', spec):
    raise SystemExit('unsubstituted placeholder left in spec')
open(e['SPEC_OUT'], 'w').write(spec)
PYSPEC
  {
    printf 'USE ROLE SYSADMIN;\n'
    printf 'CREATE SERVICE %s\n  IN COMPUTE POOL %s\n' "$SERVICE" "$SAP_POOL"
    printf '  EXTERNAL_ACCESS_INTEGRATIONS = (%s)\n' "$SAP_EAI"
    printf '  MIN_INSTANCES = 1\n  MAX_INSTANCES = 1\n'
    printf '  FROM SPECIFICATION $$\n%s$$;\n' "$(cat "$SPEC_FILE")"
    # The edge reaches the ingress with SPCS_PAT, restricted to AGENTS_SAP_USER: without this the ingress refuses it.
    printf 'GRANT SERVICE ROLE %s!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_SAP_USER;\n' "$SERVICE"
  } > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "CREATE SERVICE failed (output above)"
  info "Service created from tag :$IMAGE_TAG; endpoint usage granted to AGENTS_SAP_USER. The next deploy-spcs.sh run pins the digest."
else
step "Rolling $SERVICE onto the new digest"

# The roll also re-applies the .env settings that live in the spec env (auth mode and the write-back ceiling), so changing them in
# .env takes effect here, not only at --create.
snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" NEW_DIGEST="$NEW_DIGEST" AUTH_MODE="$AUTH_MODE" WRITEBACK="$WRITEBACK" KINDS="$KINDS" RECORD="$RECORD" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
spec = d[0]['spec']
e = os.environ
q = lambda v: '\"' + v.replace('\\\\', '\\\\\\\\').replace('\"', '\\\\\"') + '\"'
want = {'SAP_AUTH_MODE': e['AUTH_MODE'], 'SAP_ALLOW_WRITEBACK': e['WRITEBACK'], 'SAP_WRITEBACK_KINDS': e['KINDS'],
        'SAP_ALLOW_RECORD_CONTEXT': e['RECORD']}
for key, value in want.items():
    spec, n = re.subn(r'(?m)^(\\s*%s:\\s).*$' % key, lambda m: m.group(1) + q(value), spec, count=1)
    if n != 1:
        sys.exit('live spec has no %s env line; recreate the service with --create' % key)
new = e['NEW_DIGEST']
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

# --create granted the endpoint in its SQL file. A roll grants it again (idempotent), which restores it after AGENTS_SAP_USER
# was dropped and re-created: the role-grants backup skips the app database, so its replay does not.
if (( ! CREATE )); then
  GRANT_SQL="GRANT SERVICE ROLE ${SERVICE}!ALL_ENDPOINTS_USAGE TO ROLE ${SAP_USER_ROLE}"
  step "Granting ${SERVICE}!ALL_ENDPOINTS_USAGE to ${SAP_USER_ROLE}"
  if snow_sql --role SYSADMIN -q "$GRANT_SQL" >/dev/null; then
    info "granted: the edge's PAT passes the ingress"
  else
    warn "could not grant it; the ingress refuses the edge until a SYSADMIN runs: ${GRANT_SQL};"
  fi
fi

# ingress_host — the service's public ingress host; empty while the endpoint is still provisioning.
ingress_host() {
  snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE $SERVICE" 2>/dev/null | python3 -c '
import json, re, sys
try:
    rows = json.load(sys.stdin)
except ValueError:
    rows = []
for r in rows if isinstance(rows, list) else []:
    u = str(r.get("ingress_url") or "").strip()
    if re.fullmatch(r"[A-Za-z0-9.-]+", u):
        print(u)
        break' 2>/dev/null || true
}

# SPCS_BASE is written when empty. A different value (a re-created service gets a new URL) is replaced only with --update-env.
step "Ingress URL"
ingress="$(ingress_host)"
if (( CREATE )); then
  deadline=$(( $(date +%s) + INGRESS_TIMEOUT_SECS ))
  while [[ -z "$ingress" ]] && (( $(date +%s) <= deadline )); do sleep 8; ingress="$(ingress_host)"; done
fi
if [[ -z "$ingress" ]]; then
  warn "ingress URL not ready yet: SHOW ENDPOINTS IN SERVICE $SERVICE, then set SPCS_BASE=https://<ingress_url>"
else
  ingress="https://${ingress}"
  info "ingress: $ingress"
  current="$(envval SPCS_BASE)"; current="${current%/}"
  if [[ -z "$current" ]]; then
    ENV_SET_VAL="$ingress" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE to $ENV_FILE"
    info "saved SPCS_BASE to $ENV_FILE; push it with set-edge-secrets.sh"
  elif [[ "$current" == "$ingress" ]]; then
    info "SPCS_BASE matches"
  elif (( UPDATE_ENV )); then
    ENV_SET_VAL="$ingress" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE to $ENV_FILE"
    info "replaced SPCS_BASE in $ENV_FILE (--update-env); push it with set-edge-secrets.sh"
  elif (( CREATE )); then
    die "SPCS_BASE in $ENV_FILE is not the new service's ingress URL; left it unchanged.
   Replace it with: deploy-spcs.sh --no-build --update-env, then set-edge-secrets.sh"
  else
    warn "SPCS_BASE in $ENV_FILE is not the service's ingress URL; left it (re-run with --update-env to replace it)"
  fi
fi

step "Spec read-back"
live_spec=""
(( CREATE )) || live_spec="$(snow_sql --format json -q "SELECT SPEC FROM (SHOW SERVICES LIKE '${SERVICE##*.}')" 2>/dev/null || true)"
if [[ -n "$live_spec" ]]; then
  grep -q "$NEW_DIGEST" <<<"$live_spec" && info "digest pinned" || warn "live spec does not mention $NEW_DIGEST"
else
  info "spec read-back skipped"
fi

# The smoke test probes the edge; on a first install (service before edge) it could only wait and fail.
edge_url="$(envval SAP_EDGE_URL)"; edge_url="${edge_url%/}"
worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-sap}"
if [[ "${SKIP_SMOKE:-0}" == 1 ]]; then
  info "smoke test skipped (SKIP_SMOKE=1)"
elif [[ -z "$edge_url" ]]; then
  info "smoke test skipped: SAP_EDGE_URL is empty. Deploy the edge, then run smoke-test.sh"
elif ! worker_exists "$worker" "$REPO_ROOT/packages/sap-edge" \
     && [[ "$(curl -sS --max-time 10 "$edge_url/healthz" 2>/dev/null || true)" != ok ]]; then
  # No Worker of that name and nothing answering at the URL (a Node edge answers /healthz without a Worker).
  info "smoke test skipped: the edge is not deployed yet (no Worker ${worker}, no answer at SAP_EDGE_URL). Run smoke-test.sh after deploy-edge.sh"
else
  step "Smoke test"
  CONN="$(snow_conn)" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/sap/scripts/smoke-test.sh" \
    || warn "smoke-test.sh reported failures"
fi
