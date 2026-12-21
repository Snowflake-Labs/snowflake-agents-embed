#!/usr/bin/env bash
# Rebuild and redeploy the ServiceNow SPCS server container (servicenow-server). Pins the image digest.
#   deploy-spcs.sh [--create] [--update-env] [--no-build] [-c <conn>] [--skip-validate]
#   --create      first deploy: render service_spec.yml from .env and CREATE SERVICE (as SYSADMIN). Refuses an existing
#                 service. Writes the ingress URL to SPCS_BASE when it is empty, and skips the closing smoke test until
#                 the edge exists (SERVICENOW_EDGE_URL set and the Worker deployed).
#   --update-env  with --create: overwrite an SPCS_BASE that differs from the new ingress URL
# -c (or SNOWFLAKE_CONNECTION in .env) selects the snow connection, also for the smoke test.
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-sn-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"
INGRESS_TIMEOUT_SECS="${INGRESS_TIMEOUT_SECS:-120}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; CREATE=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --create)        CREATE=1; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    -h|--help)       sed -n '2,8p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/servicenow/.env}"
SERVICE="${SERVICE:-AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN}"
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
IMAGE_TAG="${IMAGE_TAG:-latest}"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/servicenow/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/env-write.sh"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"
# The smoke test (and anything else this calls) uses the same connection.
[[ -n "$CONN" ]] || CONN="$(envval SNOWFLAKE_CONNECTION)"
export CONN
[[ "$UPDATE_ENV" == 0 || "$CREATE" == 1 ]] || die "--update-env is for --create"

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

# Checked before the build so a wrong flag costs nothing.
step "Checking $SERVICE"
service_exists() {
  snow_sql --format json -q "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${SERVICE%.*}" \
    | grep -qi -- "\"${SERVICE##*.}\""
}
AUTH_MODE="$(envval SERVICENOW_AUTH_MODE)"
if (( CREATE )); then
  service_exists && die "$SERVICE already exists. Drop --create to roll it onto a new image."
  case "$AUTH_MODE" in
    external-oauth|snowflake-oauth|pat|keypair-service) ;;
    *) die "SERVICENOW_AUTH_MODE=${AUTH_MODE:-<empty>} in $ENV_FILE (expected external-oauth, snowflake-oauth, pat or keypair-service)" ;;
  esac
  [[ -n "$(envval SNOWFLAKE_ACCOUNT)" ]] || die "SNOWFLAKE_ACCOUNT is empty in $ENV_FILE"
  [[ "$AUTH_MODE" != keypair-service || -n "$(envval SNOWFLAKE_USER)" ]] || die "keypair-service needs SNOWFLAKE_USER in $ENV_FILE"
  if [[ "$AUTH_MODE" == snowflake-oauth ]]; then
    [[ -n "$(envval OAUTH_CLIENT_ID)" ]] || die "snowflake-oauth needs OAUTH_CLIENT_ID in $ENV_FILE (SYSTEM\$SHOW_OAUTH_CLIENT_SECRETS)"
    [[ -n "$(envval OAUTH_REDIRECT_URI)" || -n "$(envval SERVICENOW_EDGE_URL)" ]] || die "snowflake-oauth needs OAUTH_REDIRECT_URI or SERVICENOW_EDGE_URL in $ENV_FILE"
  fi
else
  service_exists || die "$SERVICE does not exist. First deploy: deploy-spcs.sh --create (after fill-secrets.sh --apply)."
fi

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/servicenow/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Resolving IMAGE_REPO"
IMAGE_REPO="$(
  snow_sql --format json -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_SN_APP_DB.PUBLIC" \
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
REGISTRY_IMAGE="${IMAGE_REPO}/agents-sn-app"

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

SPEC_FILE="$(mktemp -t agents_sn_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_sn_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

if (( CREATE )); then
  step "Creating $SERVICE ($AUTH_MODE, secrets schema $SECRET_SCHEMA)"
  SPEC_IN="$REPO_ROOT/apps/servicenow/service_spec.yml" SPEC_OUT="$SPEC_FILE" IMAGE_TAG="$IMAGE_TAG" \
  SECRET_SCHEMA="$SECRET_SCHEMA" AUTH_MODE="$AUTH_MODE" ACCOUNT="$(envval SNOWFLAKE_ACCOUNT)" \
  KP_USER="$(envval SNOWFLAKE_USER)" OAUTH_CLIENT_ID="$(envval OAUTH_CLIENT_ID)" OAUTH_ROLE="$(envval OAUTH_ROLE)" \
  OAUTH_REDIRECT_URI="$(envval OAUTH_REDIRECT_URI)" EDGE_URL="$(envval SERVICENOW_EDGE_URL)" \
  ALLOW_WB="$(envval SERVICENOW_ALLOW_WRITEBACK)" WB_KINDS="$(envval SERVICENOW_WRITEBACK_KINDS)" \
  ALLOW_CTX="$(envval SERVICENOW_ALLOW_RECORD_CONTEXT)" python3 - <<'PYSPEC' || die "could not render service_spec.yml"
import os, re
e = os.environ
lines = open(e['SPEC_IN']).read().splitlines()
while lines and (lines[0].startswith('#') or not lines[0].strip()):
    lines.pop(0)
spec = '\n'.join(lines) + '\n'
q = lambda v: '"' + v.replace('\\', '\\\\').replace('"', '\\"') + '"'
spec = spec.replace('<your-account>', q(e['ACCOUNT']))
spec = re.sub(r'(SERVICENOW_AUTH_MODE: ).*', lambda m: m.group(1) + e['AUTH_MODE'], spec, count=1)
spec = spec.replace('AGENTS_SN_APP_DB.CONFIG.', 'AGENTS_SN_APP_DB.%s.' % e['SECRET_SCHEMA'])
spec = re.sub(r'(agents-sn-app):latest', lambda m: m.group(1) + ':' + e['IMAGE_TAG'], spec, count=1)
if e['AUTH_MODE'] == 'keypair-service':
    spec = spec.replace('      env:\n', '      env:\n        SERVICENOW_ALLOW_KEYPAIR: "1"\n        SNOWFLAKE_USER: %s\n' % q(e['KP_USER']), 1)
    spec = spec.replace('      secrets:\n', '      secrets:\n'
        '        - snowflakeSecret:\n'
        '            objectName: AGENTS_SN_APP_DB.%s.SNOWFLAKE_PRIVATE_KEY\n'
        '          secretKeyRef: secret_string\n'
        '          envVarName: SNOWFLAKE_PRIVATE_KEY\n' % e['SECRET_SCHEMA'], 1)
spec = re.sub(r'(SERVICENOW_ALLOW_WRITEBACK: ).*', lambda m: m.group(1) + q(e['ALLOW_WB'] or 'false'), spec, count=1)
if e['WB_KINDS']:
    spec = re.sub(r'(SERVICENOW_WRITEBACK_KINDS: ).*', lambda m: m.group(1) + q(e['WB_KINDS']), spec, count=1)
spec = re.sub(r'(SERVICENOW_ALLOW_RECORD_CONTEXT: ).*', lambda m: m.group(1) + q(e['ALLOW_CTX'] or 'true'), spec, count=1)
if e['AUTH_MODE'] == 'snowflake-oauth':
    redirect = e['OAUTH_REDIRECT_URI'] or e['EDGE_URL'].rstrip('/') + '/oauth/callback'
    spec = spec.replace('      env:\n', '      env:\n        OAUTH_CLIENT_ID: %s\n        OAUTH_REDIRECT_URI: %s\n        OAUTH_ROLE: %s\n'
        % (q(e['OAUTH_CLIENT_ID']), q(redirect), q(e['OAUTH_ROLE'])), 1)
    spec = spec.replace('      secrets:\n', '      secrets:\n'
        '        - snowflakeSecret:\n'
        '            objectName: AGENTS_SN_APP_DB.%s.OAUTH_CLIENT_SECRET\n'
        '          secretKeyRef: secret_string\n'
        '          envVarName: OAUTH_CLIENT_SECRET\n' % e['SECRET_SCHEMA'], 1)
if '<' in spec and re.search(r'<[a-z-]+>', spec):
    raise SystemExit('unsubstituted placeholder left in spec')
open(e['SPEC_OUT'], 'w').write(spec)
PYSPEC
  {
    printf 'USE ROLE SYSADMIN;\n'
    printf 'CREATE SERVICE %s\n  IN COMPUTE POOL AGENTS_SN_APP_POOL\n' "$SERVICE"
    printf '  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_SN_EAI)\n  MIN_INSTANCES = 1\n  MAX_INSTANCES = 1\n'
    printf '  FROM SPECIFICATION $$\n%s$$;\n' "$(cat "$SPEC_FILE")"
  } > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "CREATE SERVICE failed (output above)"
  info "Service created from tag :$IMAGE_TAG. The next deploy-spcs.sh run pins the digest."
else
step "Rolling $SERVICE onto the new digest"

# Re-apply the .env settings the spec carries (auth mode, write-back ceiling, record context), so a
# mode switch or ceiling change takes effect with a plain redeploy.
snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" NEW_DIGEST="$NEW_DIGEST" \
    SET_SERVICENOW_AUTH_MODE="$AUTH_MODE" \
    SET_SERVICENOW_ALLOW_WRITEBACK="$(envval SERVICENOW_ALLOW_WRITEBACK)" \
    SET_SERVICENOW_WRITEBACK_KINDS="$(envval SERVICENOW_WRITEBACK_KINDS)" \
    SET_SERVICENOW_ALLOW_RECORD_CONTEXT="$(envval SERVICENOW_ALLOW_RECORD_CONTEXT)" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
spec = d[0]['spec']
new = os.environ['NEW_DIGEST']
if '@sha256:' in spec:
    spec = re.sub(r'@sha256:[0-9a-f]+', '@' + new, spec)
else:
    spec = re.sub(r'(image:\\s*\"[^\"]+\")', r'\\1\\n    sha256: \"@' + new + '\"', spec, count=1)
for key, val in os.environ.items():
    if not key.startswith('SET_SERVICENOW_') or val == '':
        continue
    name = key[len('SET_'):]
    quoted = '\"' + val + '\"' if val in ('true', 'false') else val
    spec = re.sub(r'(\b' + name + r': ).*', lambda m: m.group(1) + quoted, spec, count=1)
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

if (( CREATE )); then
  # The edge's PAT acts as the host role, which needs the service's endpoint role to pass SPCS ingress.
  role="$(envval SNOWFLAKE_AGENTS_ROLE)"; role="${role:-AGENTS_SN_USER}"
  snow_sql --role SYSADMIN -q "GRANT SERVICE ROLE $SERVICE!ALL_ENDPOINTS_USAGE TO ROLE $role" >/dev/null \
    && info "granted $SERVICE!ALL_ENDPOINTS_USAGE to $role" \
    || warn "could not grant $SERVICE!ALL_ENDPOINTS_USAGE to $role (run it as SYSADMIN)"
fi
if (( CREATE )); then
  step "Ingress URL"
  ingress=""; deadline=$(( $(date +%s) + INGRESS_TIMEOUT_SECS ))
  while :; do
    ingress="$(snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE $SERVICE" 2>/dev/null \
      | python3 -c "import sys,json;print(next((r['ingress_url'] for r in json.load(sys.stdin) if r.get('ingress_url')),''))" 2>/dev/null || true)"
    [[ -n "$ingress" && "$ingress" != *provisioning* ]] && break
    ingress=""
    (( $(date +%s) < deadline )) || break
    sleep 8
  done
  if [[ -z "$ingress" ]]; then
    warn "ingress URL not ready yet: SHOW ENDPOINTS IN SERVICE $SERVICE, then set SPCS_BASE"
  else
    url="https://${ingress#https://}"
    cur="$(envval SPCS_BASE)"; cur="${cur%/}"
    info "ingress: $url"
    if [[ -z "$cur" || ( "$cur" != "$url" && "$UPDATE_ENV" == 1 ) ]]; then
      ENV_SET_VAL="$url" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE to $ENV_FILE"
      info "SPCS_BASE written to ${ENV_FILE#"$REPO_ROOT"/}"
    elif [[ "$cur" != "$url" ]]; then
      warn "SPCS_BASE in ${ENV_FILE#"$REPO_ROOT"/} is a different URL; left it. Re-run with --update-env, or set it to $url"
    fi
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

# edge_ready — the smoke test probes the edge, so it waits until SERVICENOW_EDGE_URL is set and, on a first deploy,
# the Worker exists (deploy-edge.sh --create runs after this script). Prints why not.
edge_ready() {
  [[ -n "$(envval SERVICENOW_EDGE_URL)" ]] || { echo "SERVICENOW_EDGE_URL is empty"; return 1; }
  (( CREATE )) || return 0
  local worker net
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-servicenow}"
  net="$(envval NETWORK_MODE)"; net="${net:-public}"
  local -a wenv=(); [[ "$net" == public ]] || wenv=(--env privatelink)
  (cd "$REPO_ROOT/packages/servicenow-edge" && npx wrangler deployments list --name "$worker" ${wenv[@]+"${wenv[@]}"} >/dev/null 2>&1) \
    || { echo "the Worker $worker is not deployed yet"; return 1; }
}

if [[ "${SKIP_SMOKE:-0}" != 1 && -f "$REPO_ROOT/apps/servicenow/scripts/smoke-test.sh" ]]; then
  if why="$(edge_ready)"; then
    step "Smoke test"
    CONN="$CONN" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/servicenow/scripts/smoke-test.sh" || warn "smoke-test.sh reported failures"
  else
    info "smoke test skipped: $why. Run smoke-test.sh after deploy-edge.sh."
  fi
fi
