#!/usr/bin/env bash
# Rotate SIGMA_SHARED_SECRET (--shared) in .env, the SPCS secret and the edge Worker.
# Usage: rotate-secret.sh --shared [-c <conn>] [--no-edge]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sigma/.env}"
WHAT=""; CONN=""; EDGE=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --shared) WHAT=shared ;;
    --no-edge) EDGE=0 ;;
    -c) CONN="$2"; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
  shift
done
[[ "$WHAT" == shared ]] || { echo "usage: rotate-secret.sh --shared [-c conn] [--no-edge]" >&2; exit 2; }
[[ -f "$ENV_FILE" ]] || { echo "missing $ENV_FILE" >&2; exit 1; }
NEW="$(openssl rand -base64 48 | tr -d '\n=+/' | cut -c1-48)"
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
if grep -q '^SIGMA_SHARED_SECRET=' "$ENV_FILE"; then
  sed "s|^SIGMA_SHARED_SECRET=.*|SIGMA_SHARED_SECRET=$NEW|" "$ENV_FILE" > "$tmp"
else
  { cat "$ENV_FILE"; echo "SIGMA_SHARED_SECRET=$NEW"; } > "$tmp"
fi
cat "$tmp" > "$ENV_FILE"; chmod 600 "$ENV_FILE"
echo "Rotated SIGMA_SHARED_SECRET in $ENV_FILE (value not shown)"
fill_args=(); [[ -z "$CONN" ]] || fill_args+=(-c "$CONN")
bash "$ROOT/apps/sigma/scripts/fill-dev-secrets.sh" ${fill_args[@]+"${fill_args[@]}"}
if [[ "$EDGE" == 1 ]]; then bash "$ROOT/apps/sigma/scripts/set-edge-secrets.sh"; fi
echo "Restart the service (deploy-spcs.sh --no-build) so it reads the new secret. The browser never holds it; the edge attaches it."
[[ "$EDGE" == 1 ]] || echo "  --no-edge: run set-edge-secrets.sh (or update the Node edge env) before the restart, or service calls will 401."
