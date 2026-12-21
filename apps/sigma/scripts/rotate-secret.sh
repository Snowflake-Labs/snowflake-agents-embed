#!/usr/bin/env bash
# Rotate SIGMA_SHARED_SECRET (--shared) in .env, the SPCS secret and the edge Worker.
# Usage: rotate-secret.sh --shared [-c <conn>] [--no-edge]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/env-write.sh"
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
# env_set: mktemp + mv, mode 0600; the value never reaches argv.
ENV_SET_VAL="$(openssl rand -base64 48 | tr -d '\n=+/' | cut -c1-48)" env_set "$ENV_FILE" SIGMA_SHARED_SECRET \
  || { echo "could not write SIGMA_SHARED_SECRET to $ENV_FILE" >&2; exit 1; }
echo "Rotated SIGMA_SHARED_SECRET in $ENV_FILE (value not shown)"
fill_args=(); [[ -z "$CONN" ]] || fill_args+=(-c "$CONN")
bash "$ROOT/apps/sigma/scripts/fill-dev-secrets.sh" ${fill_args[@]+"${fill_args[@]}"}
if [[ "$EDGE" == 1 ]]; then bash "$ROOT/apps/sigma/scripts/set-edge-secrets.sh"; fi
echo "Restart the service (deploy-spcs.sh --no-build) so it reads the new secret. The browser never holds it; the edge attaches it."
[[ "$EDGE" == 1 ]] || echo "  --no-edge: run set-edge-secrets.sh (or update the Node edge env) before the restart, or service calls will 401."
