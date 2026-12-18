#!/usr/bin/env bash
# Rebuild and redeploy the Slack SPCS server container onto the new image digest. Needs Docker.
#   bash apps/slack/scripts/deploy-spcs.sh [--no-build] [-c <conn>] [--skip-validate] [--sync-writeback] [--migrate-state]
# The live spec is reused as-is (only the digest changes). --sync-writeback also copies
# SLACK_ALLOW_WRITEBACK, SLACK_WRITEBACK_KINDS and SLACK_WRITEBACK_CHANNELS from .env into its env.
# The state table must have EXPIRES_AT (claims); --migrate-state adds it to a table made by an older bootstrap.
set -euo pipefail

LOCAL_IMAGE="${LOCAL_IMAGE:-agents-slack-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

CONN=""; DO_BUILD=1; VALIDATE=1; SYNC_WB=0; MIGRATE_STATE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --no-build)      DO_BUILD=0; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    --sync-writeback) SYNC_WB=1; shift ;;
    --migrate-state) MIGRATE_STATE=1; shift ;;
    -h|--help)       sed -n '2,6p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/apps/slack/.env}"
SERVICE="${SERVICE:-AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"

if (( VALIDATE )); then
  step "Validating $ENV_FILE"
  ENV_FILE="$ENV_FILE" bash "$REPO_ROOT/apps/slack/scripts/validate-env.sh" || die "validate-env.sh failed (or pass --skip-validate)"
fi
# shellcheck source=../../../scripts/lib/snow.sh
source "$REPO_ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$REPO_ROOT/scripts/lib/env.sh"
WB_ALLOW=""; WB_KINDS=""; WB_CHANNELS=""
if (( SYNC_WB )); then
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

# The service must already exist (create-dev-service.sql); this script never creates it.
snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" NEW_DIGEST="$NEW_DIGEST" SYNC_WB="$SYNC_WB" \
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
live_spec="$(snow_sql --format json -q "SELECT SPEC FROM (SHOW SERVICES LIKE '${SERVICE##*.}')" 2>/dev/null || true)"
if [[ -n "$live_spec" ]]; then
  if grep -q "$NEW_DIGEST" <<<"$live_spec"; then info "digest pinned"; else warn "live spec does not mention $NEW_DIGEST"; fi
else
  info "spec read-back unavailable; skipped"
fi

step "Done: $SERVICE runs digest $NEW_DIGEST (tag $TRACE_TAG)"

if [[ "${SKIP_SMOKE:-0}" != 1 ]]; then
  step "Smoke test"
  CONN="$CONN" ENV_FILE="$ENV_FILE" SERVICE="$SERVICE" bash "$REPO_ROOT/apps/slack/scripts/smoke-test.sh" || warn "smoke-test.sh reported failures"
fi
