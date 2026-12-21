#!/usr/bin/env bash
# Rebuild and redeploy the Jira SPCS server container. Pins the image digest.
#   deploy-spcs.sh [--create] [--no-build] [-c <conn>] [--update-env] [--skip-validate]
#   --create      first deploy: render service_spec.yml from .env and CREATE SERVICE (as SYSADMIN) with QUERY_WAREHOUSE =
#                 JIRA_QUERY_WAREHOUSE, then grant the endpoint to AGENTS_JIRA_USER. Refuses an existing service.
#                 Validation then only warns about SPCS_BASE, SPCS_PAT and ALLOWED_ORIGIN (later install steps set them).
#   --update-env  overwrite SPCS_BASE in .env when it differs from the service's ingress URL (an empty one is always filled)
# The final smoke test runs only when JIRA_EDGE_URL is set and the edge is up (the Worker exists or /healthz answers).
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-jira-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; CREATE=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="$2"; shift 2 ;;
    --create)        CREATE=1; shift ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    -h|--help)       sed -n '2,8p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/jira/.env}"
SERVICE="${SERVICE:-AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA}"
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
IMAGE_TAG="${IMAGE_TAG:-latest}"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/jira/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"
source "$REPO_ROOT/scripts/lib/env-write.sh"
source "$REPO_ROOT/scripts/lib/preflight.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/names.sh"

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
AUTH_MODE="$(envval JIRA_AUTH_MODE)"; AUTH_MODE="${AUTH_MODE:-external-oauth}"
case "$AUTH_MODE" in
  external-oauth|pat|keypair-service) ;;
  *) die "JIRA_AUTH_MODE=${AUTH_MODE:-<empty>} in $ENV_FILE (expected external-oauth, pat or keypair-service)" ;;
esac
[[ -n "$(envval SNOWFLAKE_ACCOUNT)" ]] || die "SNOWFLAKE_ACCOUNT is empty in $ENV_FILE"
[[ "$AUTH_MODE" != keypair-service || -n "$(envval SNOWFLAKE_USER)" ]] || die "keypair-service needs SNOWFLAKE_USER in $ENV_FILE"
WAREHOUSE="$(envval JIRA_QUERY_WAREHOUSE)"
[[ "$WAREHOUSE" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] || die "JIRA_QUERY_WAREHOUSE must be a plain warehouse name (the state table runs on it)"
BOT_TRIGGER="$(envval JIRA_BOT_TRIGGER)"; BOT_TRIGGER="${BOT_TRIGGER:-/snowflake}"
BOT_KINDS="$(envval JIRA_BOT_WRITEBACK_KINDS | tr -d ' ')"
IFS=',' read -ra _kinds <<<"$BOT_KINDS"
for k in ${_kinds[@]+"${_kinds[@]}"}; do
  [[ ",$JIRA_WRITEBACK_KINDS_ALL," == *",$k,"* ]] || die "JIRA_BOT_WRITEBACK_KINDS has unknown kind \"$k\" (expected $JIRA_WRITEBACK_KINDS_ALL)"
done
PORTAL_MODE="$(envval JIRA_PORTAL_AUTH_MODE)"; PORTAL_MODE="${PORTAL_MODE:-off}"
case "$PORTAL_MODE" in
  off) ;;
  keypair-service)
    [[ -n "$(envval JIRA_PORTAL_SNOWFLAKE_USER)" && -n "$(envval JIRA_PORTAL_AGENT_FQN)" ]] \
      || die "JIRA_PORTAL_AUTH_MODE=keypair-service needs JIRA_PORTAL_SNOWFLAKE_USER and JIRA_PORTAL_AGENT_FQN in $ENV_FILE" ;;
  *) die "JIRA_PORTAL_AUTH_MODE=$PORTAL_MODE in $ENV_FILE (expected off or keypair-service)" ;;
esac
if (( CREATE )); then
  service_exists && die "$SERVICE already exists. Drop --create to roll it onto a new image."
else
  service_exists || die "$SERVICE does not exist. First deploy: deploy-spcs.sh --create (after fill-secrets.sh --apply)."
fi

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/jira/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Resolving IMAGE_REPO"
IMAGE_REPO="$(
  snow_sql --format json -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_JIRA_APP_DB.PUBLIC" \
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
REGISTRY_IMAGE="${IMAGE_REPO}/agents-jira-app"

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

SPEC_FILE="$(mktemp -t agents_jira_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_jira_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

if (( CREATE )); then
  step "Creating $SERVICE ($AUTH_MODE, secrets schema $SECRET_SCHEMA)"
  SPEC_IN="$REPO_ROOT/apps/jira/service_spec.yml" SPEC_OUT="$SPEC_FILE" IMAGE_TAG="$IMAGE_TAG" \
  SECRET_SCHEMA="$SECRET_SCHEMA" AUTH_MODE="$AUTH_MODE" ACCOUNT="$(envval SNOWFLAKE_ACCOUNT)" \
  KP_USER="$(envval SNOWFLAKE_USER)" PORTAL_MODE="$PORTAL_MODE" PORTAL_USER="$(envval JIRA_PORTAL_SNOWFLAKE_USER)" \
  PORTAL_AGENT="$(envval JIRA_PORTAL_AGENT_FQN)" BOT_TRIGGER="$BOT_TRIGGER" BOT_KINDS="$BOT_KINDS" python3 - <<'PYSPEC' || die "could not render service_spec.yml"
import os, re
e = os.environ
lines = open(e['SPEC_IN']).read().splitlines()
while lines and (lines[0].startswith('#') or not lines[0].strip()):
    lines.pop(0)
spec = '\n'.join(lines) + '\n'
q = lambda v: '"' + v.replace('\\', '\\\\').replace('"', '\\"') + '"'
spec = spec.replace('<your-account>', q(e['ACCOUNT']))
spec = re.sub(r'(JIRA_AUTH_MODE: ).*', lambda m: m.group(1) + e['AUTH_MODE'], spec, count=1)
def setenv(key, value):
    global spec
    spec, n = re.subn(r'(\n        %s: ).*' % key, lambda m: m.group(1) + q(value), spec, count=1)
    if n != 1:
        raise SystemExit('service_spec.yml has no %s env line' % key)
setenv('JIRA_BOT_TRIGGER', e['BOT_TRIGGER'])
setenv('JIRA_BOT_WRITEBACK_KINDS', e['BOT_KINDS'])
if e['PORTAL_MODE'] != 'off':
    setenv('JIRA_PORTAL_AUTH_MODE', e['PORTAL_MODE'])
    setenv('JIRA_PORTAL_SNOWFLAKE_USER', e['PORTAL_USER'])
    setenv('JIRA_PORTAL_AGENT_FQN', e['PORTAL_AGENT'])
spec = spec.replace('AGENTS_JIRA_APP_DB.CONFIG.', 'AGENTS_JIRA_APP_DB.%s.' % e['SECRET_SCHEMA'])
spec = re.sub(r'(agents-jira-app):latest', lambda m: m.group(1) + ':' + e['IMAGE_TAG'], spec, count=1)
if e['AUTH_MODE'] == 'keypair-service':
    spec = spec.replace('      env:\n', '      env:\n        JIRA_ALLOW_KEYPAIR: "1"\n        SNOWFLAKE_USER: %s\n' % q(e['KP_USER']), 1)
if '<' in spec and re.search(r'<[a-z-]+>', spec):
    raise SystemExit('unsubstituted placeholder left in spec')
open(e['SPEC_OUT'], 'w').write(spec)
PYSPEC
  {
    # The service (owned by SYSADMIN) runs the state-table SQL on its QUERY_WAREHOUSE.
    printf 'USE ROLE ACCOUNTADMIN;\nGRANT USAGE ON WAREHOUSE %s TO ROLE SYSADMIN;\n' "$WAREHOUSE"
    printf 'USE ROLE SYSADMIN;\n'
    printf 'CREATE SERVICE %s\n  IN COMPUTE POOL AGENTS_JIRA_APP_POOL\n' "$SERVICE"
    printf '  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_JIRA_EAI)\n  QUERY_WAREHOUSE = %s\n' "$WAREHOUSE"
    printf '  MIN_INSTANCES = 1\n  MAX_INSTANCES = 1\n'
    printf '  FROM SPECIFICATION $$\n%s$$;\n' "$(cat "$SPEC_FILE")"
    # The edge reaches the ingress with SPCS_PAT, restricted to AGENTS_JIRA_USER: without this the ingress refuses it.
    printf 'GRANT SERVICE ROLE %s!ALL_ENDPOINTS_USAGE TO ROLE AGENTS_JIRA_USER;\n' "$SERVICE"
  } > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "CREATE SERVICE failed (output above)"
  info "Service created from tag :$IMAGE_TAG; endpoint usage granted to AGENTS_JIRA_USER. The next deploy-spcs.sh run pins the digest."
else
step "Rolling $SERVICE onto the new digest"

# The roll also re-applies the .env settings that live in the spec env (auth mode, bot, portal), so changing them in
# .env takes effect here, not only at --create.
snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" NEW_DIGEST="$NEW_DIGEST" AUTH_MODE="$AUTH_MODE" BOT_TRIGGER="$BOT_TRIGGER" BOT_KINDS="$BOT_KINDS" \
    PORTAL_MODE="$PORTAL_MODE" PORTAL_USER="$(envval JIRA_PORTAL_SNOWFLAKE_USER)" PORTAL_AGENT="$(envval JIRA_PORTAL_AGENT_FQN)" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
spec = d[0]['spec']
e = os.environ
q = lambda v: '\"' + v.replace('\\\\', '\\\\\\\\').replace('\"', '\\\\\"') + '\"'
want = {'JIRA_AUTH_MODE': e['AUTH_MODE'], 'JIRA_BOT_TRIGGER': e['BOT_TRIGGER'], 'JIRA_BOT_WRITEBACK_KINDS': e['BOT_KINDS'],
        'JIRA_PORTAL_AUTH_MODE': e['PORTAL_MODE']}
if e['PORTAL_MODE'] != 'off':
    want.update({'JIRA_PORTAL_SNOWFLAKE_USER': e['PORTAL_USER'], 'JIRA_PORTAL_AGENT_FQN': e['PORTAL_AGENT']})
for key, value in want.items():
    spec, n = re.subn(r'(?m)^(\\s*%s:\\s).*$' % key, lambda m: m.group(1) + q(value), spec, count=1)
    if n != 1:
        sys.exit('live spec has no %s env line; recreate the service with --create' % key)
# --create adds these two only for keypair-service; switching an existing service to it would crash-loop the container.
if e['AUTH_MODE'] == 'keypair-service':
    for key in ('JIRA_ALLOW_KEYPAIR', 'SNOWFLAKE_USER'):
        if not re.search(r'(?m)^\\s*%s:\\s' % key, spec):
            sys.exit('live spec has no %s (the service was created for another JIRA_AUTH_MODE); recreate it with --create' % key)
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

step "Spec read-back"
live_spec=""
(( CREATE )) || live_spec="$(snow_sql --format json -q "SELECT SPEC FROM (SHOW SERVICES LIKE '${SERVICE##*.}')" 2>/dev/null || true)"
if [[ -n "$live_spec" ]]; then
  grep -q "$NEW_DIGEST" <<<"$live_spec" && info "digest pinned" || warn "live spec does not mention $NEW_DIGEST"
else
  info "spec read-back skipped"
fi

# SPCS_BASE is the ingress URL. A new service provisions its endpoint for a while after READY, so --create waits for it.
ingress_url() {
  snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE $SERVICE" 2>/dev/null \
    | python3 -c "import sys,json;print(next((r['ingress_url'] for r in json.load(sys.stdin) if r.get('ingress_url')),''))" 2>/dev/null || true
}
step "Ingress URL"
ingress=""
wait_s=0; (( CREATE )) && wait_s="${INGRESS_TIMEOUT_SECS:-120}"
deadline=$(( $(date +%s) + wait_s ))
while :; do
  ingress="$(ingress_url)"
  [[ -z "$ingress" || "$ingress" == *provisioning* ]] || break
  ingress=""
  (( $(date +%s) < deadline )) || break
  sleep 8
done
if [[ -z "$ingress" ]]; then
  warn "ingress URL not ready yet: SHOW ENDPOINTS IN SERVICE $SERVICE, then set SPCS_BASE (or re-run deploy-spcs.sh --no-build)"
else
  want="https://${ingress#https://}"; want="${want%/}"
  have="$(envval SPCS_BASE)"; have="${have%/}"
  info "ingress: $want"
  if [[ -z "$have" ]]; then
    ENV_SET_VAL="$want" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE to $ENV_FILE"
    info "saved SPCS_BASE to $ENV_FILE"
  elif [[ "$(printf '%s' "$have" | tr '[:upper:]' '[:lower:]')" == "$(printf '%s' "$want" | tr '[:upper:]' '[:lower:]')" ]]; then
    info "SPCS_BASE matches"
  elif (( UPDATE_ENV )); then
    ENV_SET_VAL="$want" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE to $ENV_FILE"
    info "--update-env: replaced SPCS_BASE ($have); push it with set-edge-secrets.sh"
  else
    warn "SPCS_BASE in $ENV_FILE ($have) is not this service's ingress; left it. Re-run with --update-env to replace it"
  fi
fi

# A first install deploys the edge later (deploy-edge.sh), so the smoke test runs only once the edge answers.
EDGE_URL="$(envval JIRA_EDGE_URL)"
edge_up() {
  local worker; worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-$JIRA_WORKER_DEFAULT}"
  worker_exists "$worker" "$REPO_ROOT/packages/jira-edge" \
    || [[ "$(curl -sS --max-time 5 "${EDGE_URL%/}/healthz" 2>/dev/null || true)" == ok ]]
}
if [[ "${SKIP_SMOKE:-0}" == 1 || ! -f "$REPO_ROOT/apps/jira/scripts/smoke-test.sh" ]]; then
  :
elif [[ -z "$EDGE_URL" ]]; then
  info "smoke test skipped: JIRA_EDGE_URL is unset (run smoke-test.sh after deploy-edge.sh)"
elif ! edge_up; then
  info "smoke test skipped: the edge is not deployed yet (run smoke-test.sh after deploy-edge.sh and set-edge-secrets.sh)"
else
  step "Smoke test"
  CONN="$CONN" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/jira/scripts/smoke-test.sh" || warn "smoke-test.sh reported failures"
fi
