#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
FAILS=0
check() {
  if grep -qF -- "$3" <<<"$2"; then echo "ok   $1"; else echo "FAIL $1: missing \"$3\""; FAILS=$((FAILS+1)); fi
}
boot="$(cat "$ROOT/apps/powerbi/scripts/bootstrap-dev-spcs.sql")"
check "bootstrap creates image repo" "$boot" "CREATE IMAGE REPOSITORY IF NOT EXISTS AGENTS_POWERBI_DB.PUBLIC.POWERBI_IMAGE_REPO"
svc="$(cat "$ROOT/apps/powerbi/scripts/create-dev-service.sql")"
check "create-dev-service is SYSADMIN" "$svc" "USE ROLE SYSADMIN"
check "create-dev-service image path" "$svc" "/agents_powerbi_db/public/powerbi_image_repo/agents-powerbi:latest"
for s in validate-env deploy-spcs push-dev-image fill-dev-secrets set-edge-secrets deploy-edge smoke-test package-visual; do
  f="$ROOT/apps/powerbi/scripts/$s.sh"
  if [[ -x "$f" ]] && bash -n "$f"; then echo "ok   $s.sh"; else echo "FAIL $s.sh"; FAILS=$((FAILS+1)); fi
done
pk="$(cat "$ROOT/apps/powerbi/scripts/package-visual.sh")"
check "package-visual stamps edge URL" "$pk" "POWERBI_EDGE_URL"
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "all passed"
