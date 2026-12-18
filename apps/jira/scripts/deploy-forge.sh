#!/usr/bin/env bash
# Build the Jira SPA and package the Forge app: renders apps/jira/forge/manifest.template.yml to forge/manifest.yml
# (REPLACE_APP_ID from JIRA_FORGE_APP_ARI, REPLACE_EDGE_HOST from JIRA_EDGE_URL), copies packages/jira/dist and
# forge/icon.svg to forge/static/chat (both outputs are gitignored), then runs `forge lint`. Deploys and installs
# only with explicit flags. Never changes a tracked file.
#   deploy-forge.sh [--env development|staging|production] [--no-build] [--no-lint]
#                   [--deploy] [--install [--site <host>] [--upgrade]]
#   --env      Forge environment (default FORGE_ENVIRONMENT, else development)
#   --deploy   forge deploy -e <env>
#   --install  forge install on --site (default JIRA_SITE_URL); the site must be listed in JIRA_ALLOWED_SITES
#   --upgrade  with --install: upgrade the existing installation instead of installing
# The Forge CLI logs in with FORGE_EMAIL / FORGE_API_TOKEN; when unset they come from JIRA_USERNAME / JIRA_API_TOKEN.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
FORGE_DIR="${FORGE_DIR:-$ROOT/apps/jira/forge}"
SPA_DIR="${SPA_DIR:-$ROOT/packages/jira}"
NODE_MIN="22.23.4"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
# shellcheck source=lib/jira.sh
source "$ROOT/apps/jira/scripts/lib/jira.sh"
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/jira/.env.example)"

FENV="$(envval FORGE_ENVIRONMENT)"; FENV="${FENV:-development}"
BUILD=1; LINT=1; DEPLOY=0; INSTALL=0; UPGRADE=0; SITE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env) FENV="${2:?--env needs development, staging or production}"; shift 2 ;;
    --no-build) BUILD=0; shift ;;
    --no-lint) LINT=0; shift ;;
    --deploy) DEPLOY=1; shift ;;
    --install) INSTALL=1; shift ;;
    --site) SITE="${2:?--site needs a host}"; shift 2 ;;
    --upgrade) UPGRADE=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
case "$FENV" in development|staging|production) ;; *) die "--env $FENV (expected development, staging or production)" ;; esac
[[ "$UPGRADE" == 0 || "$INSTALL" == 1 ]] || die "--upgrade needs --install"
[[ -z "$SITE" || "$INSTALL" == 1 ]] || die "--site needs --install"

# --- inputs ---
ari="$(envval JIRA_FORGE_APP_ARI)"
[[ "$ari" =~ ^ari:cloud:ecosystem::app/([0-9a-f-]{36})$ ]] || die "JIRA_FORGE_APP_ARI must be ari:cloud:ecosystem::app/<uuid> (forge register prints it)"
APP_ID="${BASH_REMATCH[1]}"
edge="$(envval JIRA_EDGE_URL)"; edge="${edge%/}"
[[ "$edge" =~ ^https://([A-Za-z0-9.-]+)$ ]] || die "JIRA_EDGE_URL must be a bare https origin without a port (Forge remotes need one)"
EDGE_HOST="${BASH_REMATCH[1]}"
reject_pages_dev_host "$EDGE_HOST"
mode="$(envval JIRA_AUTH_MODE)"; mode="${mode:-external-oauth}"
case "$mode" in
  external-oauth|keypair-service|pat) ;;
  *) die "JIRA_AUTH_MODE=$mode: a Forge build needs external-oauth, keypair-service or pat" ;;
esac
accepted="$(envval JIRA_FORGE_ENVIRONMENTS)"
in_csv "$FENV" "${accepted:-PRODUCTION}" \
  || warn "Forge environment $FENV is not in JIRA_FORGE_ENVIRONMENTS: the edge refuses calls from it until you add it and re-run set-edge-secrets.sh"
if (( INSTALL )); then
  [[ -n "$SITE" ]] || SITE="$(envval JIRA_SITE_URL)"
  SITE_HOST="$(site_host "$SITE")"
  [[ -n "$SITE_HOST" ]] || die "install site \"${SITE}\" is not a <site>.atlassian.net host (pass --site or set JIRA_SITE_URL)"
  allowed="$(envval JIRA_ALLOWED_SITES)"
  [[ -n "$allowed" ]] || die "JIRA_ALLOWED_SITES is empty; list the site hosts this app may be installed on"
  in_csv "$SITE_HOST" "$allowed" || die "refusing to install on $SITE_HOST: it is not listed in JIRA_ALLOWED_SITES"
fi

# --- Node: the SPA build and the Forge CLI both need it ---
command -v node >/dev/null || die "node not found on PATH"
if ! node_at_least "$NODE_MIN"; then
  hint=""; [[ -x /opt/homebrew/opt/node@26/bin/node ]] && hint=" Try: export PATH=\"/opt/homebrew/opt/node@26/bin:\$PATH\""
  die "Node $(node --version) is older than ${NODE_MIN}, which the Forge CLI needs.${hint}"
fi

# --- SPA ---
if (( BUILD )); then
  require_node_modules "$ROOT"
  step "Building packages/jira (edge ${edge}, ${mode})"
  (cd "$ROOT" && VITE_JIRA_EDGE_URL="$edge" VITE_JIRA_AUTH_MODE="$mode" npm run build -w packages/jira)
else
  warn "Skipping the SPA build (--no-build); using the existing packages/jira/dist"
fi
[[ -f "$SPA_DIR/dist/index.html" ]] || die "packages/jira/dist/index.html is missing; build the SPA first (drop --no-build)"
grep -rqF "$edge" "$SPA_DIR/dist" || warn "packages/jira/dist does not mention $edge: was it built for another edge?"

# --- render ---
step "Rendering forge/manifest.yml and forge/static/chat"
[[ -d "$FORGE_DIR" ]] || die "FORGE_DIR $FORGE_DIR is not a directory"
TEMPLATE="$FORGE_DIR/manifest.template.yml"
[[ -f "$TEMPLATE" ]] || die "$TEMPLATE is missing"
tmp="$(mktemp "$FORGE_DIR/.manifest.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
sed -e "s/REPLACE_APP_ID/${APP_ID}/g" -e "s/REPLACE_EDGE_HOST/${EDGE_HOST}/g" "$TEMPLATE" > "$tmp"
grep -q 'REPLACE_' "$tmp" && die "unrendered placeholder left in the manifest"
mv "$tmp" "$FORGE_DIR/manifest.yml"
static="$FORGE_DIR/static/chat"
rm -rf "$static"
mkdir -p "$static"
cp -R "$SPA_DIR/dist/." "$static/"
cp "$FORGE_DIR/icon.svg" "$static/icon.svg"
info "app ${APP_ID}, remote https://${EDGE_HOST}, $(find "$static" -type f | wc -l | tr -d ' ') file(s) in static/chat"
if (( LINT == 0 && DEPLOY == 0 && INSTALL == 0 )); then echo "ok"; exit 0; fi

# --- Forge CLI ---
command -v forge >/dev/null || die "forge not found on PATH (npm install -g @forge/cli)"
if [[ -z "${FORGE_EMAIL:-}" || -z "${FORGE_API_TOKEN:-}" ]]; then
  user="$(envval JIRA_USERNAME)"; token="$(envval JIRA_API_TOKEN)"
  if [[ -n "$user" && -n "$token" ]]; then
    export FORGE_EMAIL="$user" FORGE_API_TOKEN="$token"
    info "Forge CLI logs in as JIRA_USERNAME (FORGE_EMAIL / FORGE_API_TOKEN from .env)"
  else
    warn "FORGE_EMAIL / FORGE_API_TOKEN unset and no JIRA_USERNAME / JIRA_API_TOKEN: relying on forge login"
  fi
  unset token
fi
cd "$FORGE_DIR"
if (( LINT )); then
  step "forge lint"
  forge lint || die "forge lint failed (output above)"
fi
if (( DEPLOY )); then
  step "forge deploy -e $FENV"
  forge deploy -e "$FENV" --non-interactive || die "forge deploy failed (output above)"
fi
if (( INSTALL )); then
  args=(install --site "$SITE_HOST" --product jira -e "$FENV" --non-interactive --confirm-scopes)
  (( UPGRADE )) && args+=(--upgrade)
  step "forge ${args[*]}"
  forge "${args[@]}" || die "forge install failed (output above; an existing installation needs --upgrade)"
  info "Next: put the installation id (forge install list -e $FENV) in JIRA_ALLOWED_INSTALLATIONS, and the Custom UI"
  info "origin in ALLOWED_ORIGIN, then run set-edge-secrets.sh and fill-secrets.sh --apply --restart."
fi
echo "ok"
