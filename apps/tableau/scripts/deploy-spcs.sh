#!/usr/bin/env bash
# Rebuild and redeploy the Tableau SPCS server container (tableau-server). Pins the image digest.
#   deploy-spcs.sh [--create | --respec] [--no-build] [--update-env] [-c <conn>] [--skip-validate]
#   (no flag)  roll the existing service onto the new digest; the rest of its live spec is unchanged
#   --respec   re-render apps/tableau/service_spec.yml from .env (TABLEAU_AUTH_MODE, OAUTH_*, ceiling, CORS) and
#              ALTER SERVICE … FROM SPECIFICATION: how a service first booted in local-pat moves to its real mode
#   --create   first install: render the same spec and CREATE SERVICE (SYSADMIN), grant the endpoint role, print the
#              ingress URL and save it as SPCS_BASE when that is empty (a different value needs --update-env)
# The final smoke test is skipped while the edge URL is unset or its Worker does not exist yet.
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-tableau-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; CREATE=0; RESPEC=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="$2"; shift 2 ;;
    --create)        CREATE=1; shift ;;
    --respec)        RESPEC=1; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    -h|--help)       sed -n '2,9p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1
(( CREATE + RESPEC < 2 )) || die "--create and --respec are exclusive (--create already renders the spec)"
RENDER=$(( CREATE + RESPEC ))

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/tableau/.env}"
SERVICE="${SERVICE:-AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU}"
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
SPEC_IN="$REPO_ROOT/apps/tableau/service_spec.yml"
RENDERER="$REPO_ROOT/apps/tableau/scripts/lib/render-spec.py"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/tableau/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/env-write.sh"
source "${REPO_ROOT}/scripts/lib/preflight.sh"
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"
# smoke-test.sh (and anything else this runs) uses the same connection.
[[ -n "$CONN" ]] || CONN="$(envval SNOWFLAKE_CONNECTION)"
export CONN
TAB_BASE_URL="$(envval TAB_BASE_URL)"
TAB_BASE_HOST="$(envval TAB_BASE_HOST)"
[[ -n "$TAB_BASE_HOST" ]] || {
  TAB_BASE_HOST="${TAB_BASE_URL#https://}"
  TAB_BASE_HOST="${TAB_BASE_HOST#http://}"
  TAB_BASE_HOST="${TAB_BASE_HOST%%/*}"
}
[[ -n "$TAB_BASE_HOST" ]] || die "TAB_BASE_HOST / TAB_BASE_URL is not set"

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

SPEC_FILE="$(mktemp -t agents_tableau_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_tableau_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

# render_spec IMAGE_REF — service_spec.yml for TABLEAU_AUTH_MODE into $SPEC_FILE. Values come from .env through envval;
# for an if-set key only its presence is passed, so no secret reaches the renderer.
render_spec() {
  local kind key
  while read -r kind key; do
    if [[ "$kind" == val ]]; then export "SPECVAL_${key}=$(envval "$key")"
    elif [[ -n "$(envval "$key")" ]]; then export "SPECSET_${key}=1"
    else unset "SPECSET_${key}"; fi
  done < <(python3 "$RENDERER" --keys "$SPEC_IN")
  AUTH_MODE="$AUTH_MODE" SECRET_SCHEMA="$SECRET_SCHEMA" IMAGE_REF="$1" CORS_ORIGINS="https://${TAB_BASE_HOST}" \
    python3 "$RENDERER" "$SPEC_IN" "$SPEC_FILE" || die "could not render service_spec.yml (see above)"
}

# Checked before the build so a wrong flag or a missing secret costs nothing.
step "Checking $SERVICE"
service_exists() {
  snow_sql --format json -q "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${SERVICE%.*}" \
    | grep -qi -- "\"${SERVICE##*.}\""
}
AUTH_MODE="$(envval TABLEAU_AUTH_MODE)"
if (( CREATE )); then
  service_exists && die "$SERVICE already exists. Drop --create to roll it, or use --respec to re-apply the spec."
else
  service_exists || die "$SERVICE does not exist. First install: deploy-spcs.sh --create (after fill-dev-secrets.sh)."
fi
if (( RENDER )); then
  case "$AUTH_MODE" in
    snowflake-oauth|external-oauth|keypair-service) ;;
    pat) [[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] \
           || die "TABLEAU_AUTH_MODE=pat needs ALLOW_INSECURE_AUTH_MODE=1 in $ENV_FILE on SPCS; use snowflake-oauth (production) or keypair-service" ;;
    local-pat) die "TABLEAU_AUTH_MODE=local-pat is loopback-only and is never rendered for SPCS; set snowflake-oauth (production), external-oauth or keypair-service" ;;
    *) die "TABLEAU_AUTH_MODE=${AUTH_MODE:-<empty>} in $ENV_FILE (expected snowflake-oauth, external-oauth, keypair-service or pat)" ;;
  esac
  render_spec ":${IMAGE_TAG}"
  # Every mounted secret must exist, or CREATE/ALTER SERVICE fails after the build.
  have="$(snow_sql --format json -q "SHOW SECRETS IN SCHEMA AGENTS_TABLEAU_APP_DB.${SECRET_SCHEMA}" 2>/dev/null \
    | python3 -c 'import json,sys; print(" ".join(str(r.get("name","")).upper() for r in json.load(sys.stdin)))' 2>/dev/null || true)"
  missing=""
  for s in $(sed -nE 's/^[[:space:]]*objectName: [A-Za-z0-9_]+\.[A-Za-z0-9_]+\.([A-Za-z0-9_]+)$/\1/p' "$SPEC_FILE"); do
    [[ " $have " == *" $s "* ]] || missing="$missing $s"
  done
  [[ -z "$missing" ]] || die "the ${AUTH_MODE} spec mounts secrets that do not exist in AGENTS_TABLEAU_APP_DB.${SECRET_SCHEMA}:${missing} (run fill-dev-secrets.sh)"
  info "spec renders for ${AUTH_MODE}; every mounted secret exists"
fi

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/tableau/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Resolving IMAGE_REPO"
IMAGE_REPO="$(
  snow_sql --format json -q "SHOW IMAGE REPOSITORIES IN SCHEMA AGENTS_TABLEAU_APP_DB.PUBLIC" \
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
REGISTRY_IMAGE="${IMAGE_REPO}/agents-tableau-app"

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

if (( RENDER )); then
  render_spec "@${NEW_DIGEST}"
  grep -q "@$NEW_DIGEST" "$SPEC_FILE" || die "digest pin failed — aborting"
fi
if (( CREATE )); then
  step "Creating $SERVICE (${AUTH_MODE}, secrets schema $SECRET_SCHEMA)"
  {
    printf 'USE ROLE SYSADMIN;\n'
    printf 'CREATE SERVICE %s\n  IN COMPUTE POOL AGENTS_TABLEAU_APP_POOL\n' "$SERVICE"
    printf '  EXTERNAL_ACCESS_INTEGRATIONS = (AGENTS_TABLEAU_EAI)\n  MIN_INSTANCES = 1 MAX_INSTANCES = 1\n'
    printf '  FROM SPECIFICATION $$\n%s$$;\n' "$(cat "$SPEC_FILE")"
  } > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "CREATE SERVICE failed (output above)"
  info "Service created."
elif (( RESPEC )); then
  step "Re-applying the rendered spec to $SERVICE (${AUTH_MODE})"
  printf 'ALTER SERVICE %s FROM SPECIFICATION $$\n%s$$;\n' "$SERVICE" "$(cat "$SPEC_FILE")" > "$ALTER_FILE"
  snow_sql -f "$ALTER_FILE" || die "ALTER SERVICE failed (output above)"
  info "Spec re-rendered and applied."
else
  step "Rolling $SERVICE onto the new digest"
  snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
    | SPEC_OUT="$SPEC_FILE" TAB_HOST="$TAB_BASE_HOST" NEW_DIGEST="$NEW_DIGEST" WANT_MODE="$AUTH_MODE" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
spec = d[0]['spec']
new = os.environ['NEW_DIGEST']
if '@sha256:' in spec:
    spec = re.sub(r'@sha256:[0-9a-f]+', '@' + new, spec)
else:
    spec = re.sub(r'(image:\\s*\"[^\"]+\")', r'\\1\\n    sha256: \"@' + new + '\"', spec, count=1)
q = chr(34)
spec = re.sub(r'(Access-Control-Allow-Origin:\\s*\\[)[^\\]]*(\\])', lambda m: m.group(1) + q + 'https://' + os.environ['TAB_HOST'] + q + m.group(2), spec)
live = re.search(r'TABLEAU_AUTH_MODE:\\s*\"?([a-z-]+)', spec)
want = os.environ.get('WANT_MODE', '')
if live and want and live.group(1) != want:
    print('warning: the service runs TABLEAU_AUTH_MODE=' + live.group(1) + ' but .env says ' + want +
          '; this roll keeps the live spec. Run deploy-spcs.sh --respec to apply ' + want + '.', file=sys.stderr)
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
  # The edge's PAT acts as AGENTS_TABLEAU_USER, which needs the endpoint role to pass SPCS ingress.
  for grantee in "ROLE AGENTS_TABLEAU_USER" "USER AGENTS_TABLEAU_SVC"; do
    snow_sql --role SYSADMIN -q "GRANT SERVICE ROLE ${SERVICE}!ALL_ENDPOINTS_USAGE TO ${grantee}" >/dev/null \
      && info "granted ${SERVICE}!ALL_ENDPOINTS_USAGE to ${grantee}" \
      || warn "could not grant ${SERVICE}!ALL_ENDPOINTS_USAGE to ${grantee} (run it as SYSADMIN)"
  done
  step "Ingress URL"
  ingress=""
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    ingress="$(snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE $SERVICE" 2>/dev/null \
      | python3 -c "import sys,json;print(next((r['ingress_url'] for r in json.load(sys.stdin) if r.get('ingress_url')),''))" 2>/dev/null || true)"
    [[ -n "$ingress" && "$ingress" != *provisioning* ]] && break
    ingress=""; sleep 5
  done
  if [[ -z "$ingress" ]]; then
    warn "ingress URL not ready yet: SHOW ENDPOINTS IN SERVICE $SERVICE, then set SPCS_BASE=https://<ingress_url> in $ENV_FILE"
  else
    ingress="https://${ingress#https://}"
    info "ingress: $ingress"
    current="$(envval SPCS_BASE)"
    if [[ -z "$current" || "$current" == "$ingress" || "$UPDATE_ENV" == 1 ]]; then
      [[ "$current" == "$ingress" ]] || { ENV_SET_VAL="$ingress" env_set "$ENV_FILE" SPCS_BASE || die "could not write SPCS_BASE"; }
      info "SPCS_BASE=$ingress in $ENV_FILE"
    else
      die "SPCS_BASE in $ENV_FILE is $current, not the new ingress $ingress; re-run with --update-env to replace it (the service is created)"
    fi
  fi
fi

step "Spec read-back"
live_spec="$(snow_sql --format json -q "SELECT SPEC FROM (SHOW SERVICES LIKE '${SERVICE##*.}')" 2>/dev/null || true)"
if [[ -n "$live_spec" ]]; then
  grep -q "$NEW_DIGEST" <<<"$live_spec" && info "digest pinned" || warn "live spec does not mention $NEW_DIGEST"
  if (( RENDER )); then
    grep -Eq "TABLEAU_AUTH_MODE: [^a-z]*${AUTH_MODE}([^a-z-]|\$)" <<<"$live_spec" && info "auth mode ${AUTH_MODE}" \
      || warn "live spec does not show TABLEAU_AUTH_MODE ${AUTH_MODE}"
  fi
else
  info "spec read-back unavailable; skipped"
fi

if [[ "${SKIP_SMOKE:-0}" != 1 && -f "$REPO_ROOT/apps/tableau/scripts/smoke-test.sh" ]]; then
  edge="$(envval TABLEAU_EDGE_URL)"; [[ -n "$edge" ]] || edge="$TAB_BASE_URL"
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-tableau}"
  if [[ -z "$edge" ]]; then
    info "smoke test skipped: TABLEAU_EDGE_URL / TAB_BASE_URL is unset (deploy the edge, then run smoke-test.sh)"
  elif [[ "${SMOKE_FORCE:-0}" != 1 ]] && ! worker_exists "$worker" "$REPO_ROOT/packages/tableau-edge"; then
    info "smoke test skipped: Worker ${worker} does not exist yet (deploy-edge.sh --create, then smoke-test.sh; SMOKE_FORCE=1 for a Node edge)"
  else
    step "Smoke test"
    TABLEAU_EDGE_URL="$edge" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/tableau/scripts/smoke-test.sh" \
      || warn "smoke-test.sh reported failures"
  fi
fi
