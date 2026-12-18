#!/usr/bin/env bash
# Path A first push of linux/amd64 :latest to AGENTS_SLACK_APP_DB.PUBLIC.IMAGE_REPO. Needs Docker.
#   bash apps/slack/scripts/push-dev-image.sh [--no-build] [-c <conn>]
# Then create the service (create-dev-service.sql as SYSADMIN); later rolls use deploy-spcs.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"

CONN=""; DO_BUILD=1
LOCAL_IMAGE="${LOCAL_IMAGE:-agents-slack-app:latest}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --no-build)      DO_BUILD=0; shift ;;
    -h|--help)       sed -n '2,4p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done

# shellcheck source=../../../scripts/lib/snow.sh
source "$REPO_ROOT/scripts/lib/snow.sh"

command -v docker  >/dev/null || die "docker not found on PATH"
command -v snow    >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

step "Resolving IMAGE_REPO from SHOW IMAGE REPOSITORIES"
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
info "$REGISTRY_IMAGE"

if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/slack/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

step "Logging in to the Snowflake image registry"
snow_registry_login

step "Tagging and pushing ${REGISTRY_IMAGE}:${IMAGE_TAG}"
docker tag "$LOCAL_IMAGE" "${REGISTRY_IMAGE}:${IMAGE_TAG}"
PUSH_OUT="$(docker push "${REGISTRY_IMAGE}:${IMAGE_TAG}")"
echo "$PUSH_OUT" | tail -1
DIGEST="$(echo "$PUSH_OUT" | grep -oE 'sha256:[0-9a-f]{64}' | tail -1 || true)"
[[ -n "$DIGEST" ]] && info "digest $DIGEST"

step "Done: IMAGE_REPO has ${REGISTRY_IMAGE}:${IMAGE_TAG}"
info "Next: run create-dev-service.sql as SYSADMIN, then deploy-spcs.sh for later changes."
