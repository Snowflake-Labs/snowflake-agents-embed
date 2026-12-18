#!/usr/bin/env bash
# rebuild & redeploy the Tableau SPCS server container. Pins the image digest.
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-tableau-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="$2"; shift 2 ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    -h|--help)       sed -n '2,3p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/tableau/.env}"
SERVICE="${SERVICE:-AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU}"
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
IMAGE_TAG="${IMAGE_TAG:-latest}"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  ENV_FILE="$ENV_FILE" bash "$REPO_ROOT/apps/tableau/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
TAB_BASE_URL="$(envval TAB_BASE_URL)"
TAB_BASE_HOST="$(envval TAB_BASE_HOST)"
[[ -n "$TAB_BASE_HOST" ]] || {
  TAB_BASE_HOST="${TAB_BASE_URL#https://}"
  TAB_BASE_HOST="${TAB_BASE_HOST#http://}"
  TAB_BASE_HOST="${TAB_BASE_HOST%%/*}"
}
[[ -n "$TAB_BASE_HOST" ]] || die "TAB_BASE_HOST / TAB_BASE_URL is not set"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/snow.sh"

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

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

step "Rolling $SERVICE onto the new digest"
SPEC_FILE="$(mktemp -t agents_tableau_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_tableau_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" TAB_HOST="$TAB_BASE_HOST" NEW_DIGEST="$NEW_DIGEST" python3 -c "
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
live_spec="$(snow_sql --format json -q "SELECT SPEC FROM (SHOW SERVICES LIKE '${SERVICE##*.}')" 2>/dev/null || true)"
if [[ -n "$live_spec" ]]; then
  grep -q "$NEW_DIGEST" <<<"$live_spec" && info "digest pinned" || warn "live spec does not mention $NEW_DIGEST"
else
  info "spec read-back unavailable; skipped"
fi

if [[ "${SKIP_SMOKE:-0}" != 1 && ( -x "$REPO_ROOT/apps/tableau/scripts/smoke-test.sh" || -f "$REPO_ROOT/apps/tableau/scripts/smoke-test.sh" ) ]]; then
  step "Smoke test"
  ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/tableau/scripts/smoke-test.sh" || warn "smoke-test.sh reported failures"
fi
