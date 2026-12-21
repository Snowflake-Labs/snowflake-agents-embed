#!/usr/bin/env bash
# Rebuild and redeploy the Slack SPCS server container onto the new image digest. Needs Docker.
#   bash apps/slack/scripts/deploy-spcs.sh [--create] [--no-build] [-c <conn>] [--update-env] [--skip-validate]
#     [--sync-writeback] [--sync-features] [--migrate-state]
# The live spec is reused as-is (only the digest changes). --sync-writeback also copies
# SLACK_ALLOW_WRITEBACK, SLACK_WRITEBACK_KINDS and SLACK_WRITEBACK_CHANNELS from .env into its env. --sync-features
# copies the FF_* web chat flags from apps/slack/service_spec.yml into it (a service created before they were added has none).
# The state table must have EXPIRES_AT (claims); --migrate-state adds it to a table made by an older bootstrap.
#   --create      first deploy: render create-dev-service.sql from .env (warehouse, auth mode, edge URL, write-back
#                 keys, keypair user) into a temp file and run it: CREATE SERVICE as SYSADMIN plus the endpoint grant to
#                 AGENTS_SLACK_USER. Refuses an existing service. Validation then only warns about SPCS_BASE.
#   --update-env  overwrite SPCS_BASE in .env when it differs from the service's ingress URL (an empty one is always filled)
# The final smoke test runs only when EDGE_PUBLIC_URL is set and the edge is up (the Worker exists or /healthz answers).
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-slack-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; SYNC_WB=0; SYNC_FF=0; MIGRATE_STATE=0; CREATE=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --create)        CREATE=1; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    --sync-writeback) SYNC_WB=1; shift ;;
    --sync-features) SYNC_FF=1; shift ;;
    --migrate-state) MIGRATE_STATE=1; shift ;;
    -h|--help)       sed -n '2,14p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/slack/.env}"
SERVICE="${SERVICE:-AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  # --create runs before the edge exists, so validate-env.sh only warns about SPCS_BASE then.
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/slack/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=../../../scripts/lib/snow.sh
source "$REPO_ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$REPO_ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "$REPO_ROOT/scripts/lib/env-write.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$REPO_ROOT/scripts/lib/preflight.sh"
# snow_sql reads CONN; the smoke test gets it too.
export CONN
WB_ALLOW=""; WB_KINDS=""; WB_CHANNELS=""
if (( SYNC_WB || CREATE )); then
  WB_ALLOW="$(envval SLACK_ALLOW_WRITEBACK)"; WB_ALLOW="${WB_ALLOW:-false}"
  WB_KINDS="$(envval SLACK_WRITEBACK_KINDS)"; WB_CHANNELS="$(envval SLACK_WRITEBACK_CHANNELS)"
  # validate-env.sh checks the values; the guard here keeps the YAML well-formed when it is skipped.
  for v in "$WB_ALLOW" "$WB_KINDS" "$WB_CHANNELS"; do
    [[ "$v" =~ ^[A-Za-z0-9,]*$ ]] || die "write-back keys must be letters, digits and commas"
  done
fi

command -v docker  >/dev/null || die "docker not found on PATH"
command -v snow    >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

# Checked before the build so a wrong flag costs nothing.
step "Checking $SERVICE"
service_exists() {
  snow_sql --format json -q "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${SERVICE%.*}" \
    | grep -qi -- "\"${SERVICE##*.}\""
}
if (( CREATE )); then
  service_exists && die "$SERVICE already exists. Drop --create to roll it onto a new image."
  WAREHOUSE="$(envval SLACK_QUERY_WAREHOUSE)"
  [[ "$WAREHOUSE" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "SLACK_QUERY_WAREHOUSE must be a plain identifier (got '${WAREHOUSE}')"
  AUTH_MODE="$(envval SLACK_AUTH_MODE)"; AUTH_MODE="${AUTH_MODE:-snowflake-oauth}"
  case "$AUTH_MODE" in
    snowflake-oauth|external-oauth|pat|keypair-service) ;;
    *) die "SLACK_AUTH_MODE=$AUTH_MODE cannot run on SPCS (expected snowflake-oauth|external-oauth|pat|keypair-service)" ;;
  esac
  EDGE="$(envval EDGE_PUBLIC_URL)"; EDGE="${EDGE%/}"
  [[ "$EDGE" =~ ^https://[A-Za-z0-9.:-]+$ ]] || die "EDGE_PUBLIC_URL must be a bare https origin (got '${EDGE}')"
  KP_USER=""
  if [[ "$AUTH_MODE" == keypair-service ]]; then
    KP_USER="$(envval SNOWFLAKE_USER)"
    [[ "$KP_USER" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "keypair-service needs SNOWFLAKE_USER (a plain identifier) in $ENV_FILE"
  fi
else
  service_exists || die "$SERVICE does not exist. First deploy: deploy-spcs.sh --create (after fill-dev-secrets.sh)."
fi

STATE_TABLE="${STATE_TABLE:-AGENTS_SLACK_APP_DB.STATE.SLACK_STATE}"
step "Checking $STATE_TABLE has EXPIRES_AT"
HAS_EXPIRES="$(
  snow_sql --format json -q "SHOW COLUMNS LIKE 'EXPIRES_AT' IN TABLE $STATE_TABLE" \
    | python3 -c 'import json, sys; r = json.load(sys.stdin); print(len(r if isinstance(r, list) else [r]))'
)" || die "cannot read $STATE_TABLE (run bootstrap-dev-spcs.sql)"
if [[ "$HAS_EXPIRES" == 0 ]]; then
  (( MIGRATE_STATE )) || die "$STATE_TABLE has no EXPIRES_AT; every claim and read fails. Re-run with --migrate-state (adds the column)"
  snow_sql -q "ALTER TABLE $STATE_TABLE ADD COLUMN IF NOT EXISTS EXPIRES_AT TIMESTAMP_NTZ" >/dev/null
  info "added EXPIRES_AT"
fi

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/slack/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Resolving IMAGE_REPO"
IMAGE_REPO="$(
  snow_sql --format json -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_SLACK_APP_DB.PUBLIC" \
    | python3 -c '
import json, sys
rows = json.load(sys.stdin)
if isinstance(rows, dict):
    rows = [rows]
matches = [r for r in rows if str(r.get("name", "")).upper() == "IMAGE_REPO"]
if not matches:
    sys.exit("IMAGE_REPO not found in AGENTS_SLACK_APP_DB.PUBLIC (run bootstrap-dev-spcs.sql)")
print(matches[0]["repository_url"].strip())
'
)"
[[ -n "$IMAGE_REPO" ]] || die "empty repository_url for IMAGE_REPO"
REGISTRY_IMAGE="${IMAGE_REPO}/agents-slack-app"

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
NEW_DIGEST="$(echo "$PUSH_OUT" | grep -oE 'sha256:[0-9a-f]{64}' | tail -1 || true)"
[[ -n "$NEW_DIGEST" ]] || die "could not determine the pushed image digest"
info "New digest: $NEW_DIGEST"

step "Rolling $SERVICE onto the new digest"
SPEC_FILE="$(mktemp -t agents_slack_spec.XXXXXX)"
ALTER_FILE="$(mktemp -t agents_slack_alter.XXXXXX)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

if (( CREATE )); then
  step "Creating $SERVICE ($AUTH_MODE) from create-dev-service.sql"
  # Rendered into a temp file only; the tracked SQL keeps its REPLACE_WITH_* placeholders.
  SQL_IN="$REPO_ROOT/apps/slack/scripts/create-dev-service.sql" SQL_OUT="$ALTER_FILE" IMAGE_TAG="$IMAGE_TAG" \
  WAREHOUSE="$WAREHOUSE" AUTH_MODE="$AUTH_MODE" EDGE="$EDGE" KP_USER="$KP_USER" \
  WB_SLACK_ALLOW_WRITEBACK="$WB_ALLOW" WB_SLACK_WRITEBACK_KINDS="$WB_KINDS" WB_SLACK_WRITEBACK_CHANNELS="$WB_CHANNELS" \
    python3 - <<'PYSQL' || die "could not render create-dev-service.sql"
import os, re
e = os.environ
sql = open(e['SQL_IN']).read()
for k, v in (('REPLACE_WITH_SLACK_QUERY_WAREHOUSE', e['WAREHOUSE']), ('REPLACE_WITH_SLACK_AUTH_MODE', e['AUTH_MODE']),
             ('REPLACE_WITH_EDGE_PUBLIC_URL', e['EDGE'])):
    if k not in sql:
        raise SystemExit('create-dev-service.sql has no %s' % k)
    sql = sql.replace(k, v)
def setenv(key, value):
    global sql
    sql, n = re.subn(r'^(\s+%s: ).*$' % key, lambda m: m.group(1) + '"' + value + '"', sql, count=1, flags=re.M)
    if n != 1:
        raise SystemExit('create-dev-service.sql has no %s env line' % key)
for key in ('SLACK_ALLOW_WRITEBACK', 'SLACK_WRITEBACK_KINDS', 'SLACK_WRITEBACK_CHANNELS'):
    if e['WB_' + key]:
        setenv(key, e['WB_' + key])
if e['KP_USER']:
    setenv('SNOWFLAKE_USER', e['KP_USER'])
    setenv('SLACK_ALLOW_KEYPAIR', '1')
sql = re.sub(r'(agents-slack-app):latest', lambda m: m.group(1) + ':' + e['IMAGE_TAG'], sql, count=1)
if 'REPLACE_WITH_' in sql:
    raise SystemExit('unrendered REPLACE_WITH_ placeholder left')
open(e['SQL_OUT'], 'w').write(sql)
PYSQL
  snow_sql -f "$ALTER_FILE" >/dev/null || die "CREATE SERVICE failed (output above)"
  info "Service created from tag :$IMAGE_TAG; endpoint usage granted to AGENTS_SLACK_USER. The next deploy-spcs.sh run pins the digest."
else
snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" NEW_DIGEST="$NEW_DIGEST" SYNC_WB="$SYNC_WB" SYNC_FF="$SYNC_FF" \
    FF_LINES="$(grep -E '^[[:space:]]+FF_[A-Z_]+:' "$REPO_ROOT/apps/slack/service_spec.yml" | sed 's/^[[:space:]]*//')" \
    WB_SLACK_ALLOW_WRITEBACK="$WB_ALLOW" WB_SLACK_WRITEBACK_KINDS="$WB_KINDS" WB_SLACK_WRITEBACK_CHANNELS="$WB_CHANNELS" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
if not d:
    sys.exit('service not found; create it with create-dev-service.sql first')
spec = d[0]['spec']
new = os.environ['NEW_DIGEST']
if '@sha256:' in spec:
    spec = re.sub(r'@sha256:[0-9a-f]+', '@' + new, spec)
else:
    spec = re.sub(r'(image:\\s*\"?[^\"\\n]+\"?)', r'\\1\\n    sha256: \"@' + new + '\"', spec, count=1)
if os.environ['SYNC_WB'] == '1':
    for key in ('SLACK_ALLOW_WRITEBACK', 'SLACK_WRITEBACK_KINDS', 'SLACK_WRITEBACK_CHANNELS'):
        line = key + ': \\'' + os.environ['WB_' + key] + '\\''
        if re.search(r'^\\s+' + key + r':.*$', spec, flags=re.M):
            spec = re.sub(r'^(\\s+)' + key + r':.*$', lambda m: m.group(1) + line, spec, count=1, flags=re.M)
        else:
            m = re.search(r'^(\\s+)env:\\n(\\s+)', spec, flags=re.M)
            if not m:
                sys.exit('no env: block in the live spec; cannot sync write-back')
            spec = spec[:m.end()] + line + '\\n' + m.group(2) + spec[m.end():]
    print('write-back env synced from .env', file=sys.stderr)
if os.environ['SYNC_FF'] == '1':
    for line in filter(None, os.environ['FF_LINES'].splitlines()):
        key = line.split(':', 1)[0]
        if re.search(r'^\\s+' + key + r':.*$', spec, flags=re.M):
            spec = re.sub(r'^(\\s+)' + key + r':.*$', lambda m: m.group(1) + line, spec, count=1, flags=re.M)
        else:
            m = re.search(r'^(\\s+)env:\\n(\\s+)', spec, flags=re.M)
            if not m:
                sys.exit('no env: block in the live spec; cannot sync the feature flags')
            spec = spec[:m.end()] + line + '\\n' + m.group(2) + spec[m.end():]
    print('feature flags synced from service_spec.yml', file=sys.stderr)
spec = spec.lstrip()
if spec.startswith('---'):
    spec = spec.split('\\n', 1)[1]
open(os.environ['SPEC_OUT'], 'w').write(spec)
print('digest pinned in spec:', new, file=sys.stderr)
"

grep -q "@$NEW_DIGEST" "$SPEC_FILE" || die "digest swap failed; aborting before ALTER"
printf 'ALTER SERVICE %s FROM SPECIFICATION $$\n%s$$;\n' "$SERVICE" "$(cat "$SPEC_FILE")" > "$ALTER_FILE"
snow_sql -f "$ALTER_FILE" || die "ALTER SERVICE failed (output above)"
info "Spec reapplied."
fi

step "Waiting for $SERVICE to become READY (timeout ${READY_TIMEOUT_SECS}s)"
deadline=$(( $(date +%s) + READY_TIMEOUT_SECS ))
while :; do
  status="$(snow_sql --format json -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$SERVICE')" 2>/dev/null \
    | python3 -c "import sys,json;d=json.load(sys.stdin);r=json.loads(list(d[0].values())[0])[0];print(r['status'],'|',r.get('message',''),'| restarts=',r.get('restartCount'))" 2>/dev/null || echo "UNKNOWN")"
  echo "  $status"
  [[ "$status" == READY* ]] && break
  if (( $(date +%s) > deadline )); then die "service did not reach READY within ${READY_TIMEOUT_SECS}s"; fi
  sleep 8
done

step "Spec read-back"
live_spec=""
(( CREATE )) || live_spec="$(snow_sql --format json -q "SELECT SPEC FROM (SHOW SERVICES LIKE '${SERVICE##*.}')" 2>/dev/null || true)"
if [[ -n "$live_spec" ]]; then
  if grep -q "$NEW_DIGEST" <<<"$live_spec"; then info "digest pinned"; else warn "live spec does not mention $NEW_DIGEST"; fi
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

step "Done: $SERVICE runs digest $NEW_DIGEST (tag $TRACE_TAG)"

# A first install deploys the edge later (deploy-edge.sh), so the smoke test runs only once the edge answers.
EDGE_URL="$(envval EDGE_PUBLIC_URL)"
edge_up() {
  local worker; worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-slack}"
  worker_exists "$worker" "$REPO_ROOT/packages/slack-edge" \
    || [[ "$(curl -sS --max-time 5 "${EDGE_URL%/}/healthz" 2>/dev/null || true)" == ok ]]
}
if [[ "${SKIP_SMOKE:-0}" == 1 ]]; then
  :
elif [[ -z "$EDGE_URL" ]]; then
  info "smoke test skipped: EDGE_PUBLIC_URL is unset (run smoke-test.sh after deploy-edge.sh)"
elif ! edge_up; then
  info "smoke test skipped: the edge is not deployed yet (run smoke-test.sh after deploy-edge.sh and set-edge-secrets.sh)"
else
  step "Smoke test"
  CONN="$CONN" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/slack/scripts/smoke-test.sh" || warn "smoke-test.sh reported failures"
fi
