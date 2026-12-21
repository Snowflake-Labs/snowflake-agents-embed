#!/usr/bin/env bash
# Push edge secrets to the Worker. Dies if the Worker is missing unless --create. Never echoes values.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sigma/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/env-write.sh"
source "$ROOT/scripts/lib/preflight.sh"
EDGE_DIR="$ROOT/packages/sigma-edge"
CREATE=0; ENVFLAG=()
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    -h|--help) sed -n '2p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
net="$(envval NETWORK_MODE)"; net="${net:-public}"
[[ "$net" == "privatelink" ]] && ENVFLAG=(--env privatelink)
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-sigma}"
require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

# SPCS_BASE comes from deploy-spcs.sh --create; check it before generating anything.
[[ -n "$(envval SPCS_BASE)" ]] || die "SPCS_BASE is empty in $ENV_FILE: create the service first (deploy-spcs.sh --create saves it)"
# EDGE_SESSION_SECRET keys the X-Edge-Session handle. Generated once and saved, so rotating it is explicit.
if [[ -z "$(envval EDGE_SESSION_SECRET)" ]]; then
  ENV_SET_VAL="$(openssl rand -base64 48 | tr -d '\n')" env_set "$ENV_FILE" EDGE_SESSION_SECRET \
    || die "could not write EDGE_SESSION_SECRET to $ENV_FILE"
  echo "  generated EDGE_SESSION_SECRET and saved it to $ENV_FILE"
fi

put() {
  local key="$1" required="$2" val
  val="$(envval "$key")"
  if [[ -z "$val" ]]; then
    [[ "$required" == 1 ]] && die "$key is empty in $ENV_FILE"
    echo "  skip  $key (unset)"; return 0
  fi
  (cd "$EDGE_DIR" && printf '%s' "$val" | npx wrangler secret put "$key" --name "$WORKER" ${ENVFLAG[@]+"${ENVFLAG[@]}"} >/dev/null)
  echo "  set   $key"
}
put SPCS_BASE 1
put SPCS_PAT 1
put ALLOWED_ORIGIN 1
put SIGMA_AUTH_MODE 1
put SIGMA_SHARED_SECRET 0
put EDGE_SESSION_SECRET 1
# Always pushed: an unset value writes the default, so a stale optional secret on the Worker cannot survive.
if [[ -z "$(envval SIGMA_EDGE_SESSION)" ]]; then
  (cd "$EDGE_DIR" && printf 'required' | npx wrangler secret put SIGMA_EDGE_SESSION --name "$WORKER" ${ENVFLAG[@]+"${ENVFLAG[@]}"} >/dev/null)
  echo "  set   SIGMA_EDGE_SESSION (required, default)"
else
  put SIGMA_EDGE_SESSION 0
fi
put SIGMA_FRAME_ANCESTORS 0
put SIGMA_ALLOW_LOCALHOST_ORIGIN 0
echo "ok"
