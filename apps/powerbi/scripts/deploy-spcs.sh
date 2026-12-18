#!/usr/bin/env bash
# Rebuild & roll the Power BI SPCS server container onto the new image digest. The service must already exist.
# --update: reapply apps/powerbi/service_spec.yml (digest-pinned) instead of the service's current spec.
set -euo pipefail

SERVICE="${SERVICE:-AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI}"
LOCAL_IMAGE="${LOCAL_IMAGE:-agents-powerbi:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
step() { echo -e "\n${GREEN}▶ $*${NC}"; }
info() { echo -e "  $*"; }
warn() { echo -e "${YELLOW}!  $*${NC}"; }
die()  { echo -e "${RED}✗  $*${NC}" >&2; exit 1; }

CONN=""; DO_BUILD=1; VALIDATE=1; UPDATE_SPEC=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="$2"; shift 2 ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    --update)        UPDATE_SPEC=1; shift ;;
    -h|--help)       sed -n '2,4p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"

if (( VALIDATE )); then
  step "Validating apps/powerbi/.env"
  bash "$REPO_ROOT/apps/powerbi/scripts/validate-env.sh" || die "validate-env.sh failed"
fi
ENV_FILE="${REPO_ROOT}/apps/powerbi/.env"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
SNOWFLAKE_ACCOUNT_VAL="$(envval SNOWFLAKE_ACCOUNT)"

snow_sql() {
  if [[ -n "$CONN" ]]; then
    snow sql -c "$CONN" --enable-templating none "$@"
  else
    snow sql --enable-templating none "$@"
  fi
}
snow_registry_login() {
  if [[ -n "$CONN" ]]; then
    snow spcs image-registry login -c "$CONN"
  else
    snow spcs image-registry login
  fi
}

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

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

step "Rolling $SERVICE onto the new digest"
SPEC_FILE="$(mktemp -t agents_powerbi_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_powerbi_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

if (( UPDATE_SPEC )); then
  [[ -n "$SNOWFLAKE_ACCOUNT_VAL" ]] || die "SNOWFLAKE_ACCOUNT is not set (needed to render service_spec.yml)"
  SRC_SPEC="$REPO_ROOT/apps/powerbi/service_spec.yml"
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
