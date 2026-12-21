#!/usr/bin/env bash
# Read-only check of apps/salesforce/.env. Never prints a value.
#   validate-env.sh [--live] [-c <conn>]
#   --live  also checks the sf CLI login, the Worker's secret names, and probes the edge for drift between .env and
#           what is deployed: /healthz, /session/* (auth mode, ALLOWED_ORIGIN) and /api/config (SPCS_BASE, SPCS_PAT,
#           the container's auth mode). Probes send no credential and mint nothing in external-oauth mode. Read-only
#           Snowflake checks (snow -c, else SNOWFLAKE_CONNECTION): the account, AGENTS_SFDC_USER's agent and endpoint
#           grants and no secret grants, and AGENTS_SFDC_SVC's network policy.
# VALIDATE_FOR=spcs-create (set by deploy-spcs.sh --create) makes a missing SPCS_BASE a warning.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/salesforce/.env}"
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/snow.sh"
LIVE=0; CONN="${CONN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
need() { [[ -n "$(envval "$1")" ]] && ok "$1" || fail "$1 is missing"; }
minlen() { local v; v="$(envval "$1")"; [[ -z "$v" ]] && return 0; (( ${#v} >= $2 )) && ok "$1 length" || fail "$1 is shorter than $2 chars"; }

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (copy apps/salesforce/.env.example)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
[[ "$perm" =~ ^[46]00$ ]] && ok ".env permissions $perm" || warn ".env permissions are $perm (chmod 600)"

echo "Core"
need SNOWFLAKE_ACCOUNT
mode="$(envval SALESFORCE_AUTH_MODE)"
case "$mode" in
  local-pat|pat|keypair-service|external-oauth) ok "SALESFORCE_AUTH_MODE=$mode" ;;
  *) fail "SALESFORCE_AUTH_MODE=$mode (expected local-pat|pat|keypair-service|external-oauth)" ;;
esac
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;; *) fail "NETWORK_MODE=$net" ;; esac

echo "Edge"
# deploy-spcs.sh --create runs before the service (and so its ingress URL) exists; it writes SPCS_BASE itself.
if [[ "${VALIDATE_FOR:-}" == spcs-create && -z "$(envval SPCS_BASE)" ]]; then
  warn "SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"
else
  need SPCS_BASE
fi
need SPCS_PAT; need ALLOWED_ORIGIN
IFS=',' read -ra origins <<<"$(envval ALLOWED_ORIGIN)"
for o in ${origins[@]+"${origins[@]}"}; do
  o="${o// /}"; [[ -z "$o" ]] && continue
  [[ "$o" =~ ^https://[^/]+$ ]] && ok "ALLOWED_ORIGIN entry $o" || fail "ALLOWED_ORIGIN entry '$o' must be a bare https origin"
done
if [[ "$net" != public ]]; then
  vpc="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -z "$vpc" || "$vpc" == REPLACE_* ]] && fail "SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=$net" || ok SPCS_VPC_SERVICE_ID
fi
minlen EDGE_SESSION_SECRET 32
[[ -z "$(envval EDGE_SESSION_SECRET)" ]] && warn "EDGE_SESSION_SECRET is unset (set-edge-secrets.sh generates it)"
edge="$(envval SALESFORCE_EDGE_URL)"
[[ -z "$edge" || "$edge" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] && ok "SALESFORCE_EDGE_URL" || fail "SALESFORCE_EDGE_URL must be a bare https origin"

echo "Auth ($mode)"
case "$mode" in
  local-pat|pat|keypair-service) need SALESFORCE_SHARED_SECRET; minlen SALESFORCE_SHARED_SECRET 32 ;;
esac
case "$mode" in
  external-oauth)
    need SALESFORCE_JWT_ISSUER; need SALESFORCE_JWT_AUDIENCE
    [[ -z "$(envval SALESFORCE_JWT_PUBLIC_KEY)" ]] && warn "SALESFORCE_JWT_PUBLIC_KEY is unset (run setup-cert.sh)" || ok SALESFORCE_JWT_PUBLIC_KEY ;;
  keypair-service)
    need SNOWFLAKE_USER
    [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]] && ok SNOWFLAKE_PRIVATE_KEY || fail "SNOWFLAKE_PRIVATE_KEY (or _FILE) is missing" ;;
    # SALESFORCE_ALLOW_KEYPAIR=1 is a container env var; deploy-spcs.sh --create adds it to the spec.
esac
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] && warn "ALLOW_INSECURE_AUTH_MODE=1 (dev only)"
[[ "$(envval SALESFORCE_ALLOW_LOCALHOST_ORIGIN)" == 1 ]] && warn "SALESFORCE_ALLOW_LOCALHOST_ORIGIN=1 (dev only)"

echo "Salesforce org"
[[ -n "$(envval SF_ORG_ALIAS)" ]] && ok SF_ORG_ALIAS || fail "SF_ORG_ALIAS is missing (the sf alias you log in with)"
login="$(envval SF_LOGIN_URL)"
[[ -z "$login" || "$login" =~ ^https://[A-Za-z0-9.-]+$ ]] && ok "SF_LOGIN_URL" || fail "SF_LOGIN_URL must be a bare https URL (login.salesforce.com, test.salesforce.com or My Domain)"

if (( LIVE )); then
  echo "Live"
  # sf CLI: subshell so sf.sh's die only ends the check.
  if (source "${REPO_ROOT}/scripts/lib/log.sh"; source "${REPO_ROOT}/apps/salesforce/scripts/lib/sf.sh"; require_sf_cli) 2>&1 | sed 's/^/        /'; [[ "${PIPESTATUS[0]}" == 0 ]]; then
    ok "sf org $(envval SF_ORG_ALIAS) is logged in"
  else
    fail "sf CLI check (above)"
  fi

  # Worker secret names (Cloudflare edge only; a Node edge has no Worker).
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-salesforce}"
  wenv=(); [[ "$net" == public ]] || wenv=(--env privatelink)
  repush="bash apps/salesforce/scripts/set-edge-secrets.sh --$net"
  names="$(cd "${REPO_ROOT}/packages/salesforce-edge" && npx wrangler secret list --name "$worker" ${wenv[@]+"${wenv[@]}"} 2>/dev/null || true)"
  if [[ "$names" == *'"name"'* ]]; then
    expect=(SPCS_BASE SPCS_PAT ALLOWED_ORIGIN SALESFORCE_AUTH_MODE EDGE_SESSION_SECRET)
    case "$mode" in
      external-oauth) expect+=(SALESFORCE_JWT_PUBLIC_KEY SALESFORCE_JWT_ISSUER SALESFORCE_JWT_AUDIENCE) ;;
      pat|keypair-service) expect+=(SALESFORCE_SHARED_SECRET) ;;
    esac
    for k in "${expect[@]}"; do
      [[ "$names" == *"\"$k\""* ]] && ok "Worker secret $k" || fail "Worker $worker has no secret $k: $repush"
    done
  else
    warn "could not list secrets of Worker $worker (Node edge, not logged in to wrangler, or wrong EDGE_WORKER_NAME); skipped"
  fi

  if [[ -z "$edge" ]]; then fail "SALESFORCE_EDGE_URL is required for --live"
  else
    e="${edge%/}"
    origin="$(envval ALLOWED_ORIGIN)"; origin="${origin%%,*}"; origin="${origin// /}"
    probe() { local c; c="$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$@" 2>/dev/null || true)"; printf '%s' "${c:-000}"; }
    body="$(mktemp)"; trap 'rm -f "$body"' EXIT

    code="$(probe "$e/healthz")"
    [[ "$code" == 200 ]] && ok "edge /healthz $code" || fail "edge /healthz $code (SALESFORCE_EDGE_URL wrong or edge down)"

    # Session endpoint for this mode. An empty JSON body never mints a session in external-oauth mode.
    if [[ "$mode" == external-oauth ]]; then
      code="$(probe -X POST -H "Origin: $origin" -H 'Content-Type: application/json' --data '{}' "$e/session/jwt")"
      case "$code" in
        400) ok "edge /session/jwt answers in external-oauth mode with ALLOWED_ORIGIN" ;;
        403) fail "edge rejects ALLOWED_ORIGIN (/session/jwt 403): the Worker's ALLOWED_ORIGIN differs; $repush" ;;
        409) fail "edge is not in external-oauth mode (/session/jwt 409): SALESFORCE_AUTH_MODE differs; $repush" ;;
        500) fail "edge misconfigured (/session/jwt 500): SPCS_BASE, SPCS_PAT or EDGE_SESSION_SECRET missing; $repush" ;;
        000) fail "edge /session/jwt unreachable" ;;
        *) fail "edge /session/jwt $code" ;;
      esac
    else
      code="$(probe -X POST -H "Origin: $origin" "$e/session/service")"
      case "$code" in
        200) ok "edge /session/service answers in $mode mode with ALLOWED_ORIGIN" ;;
        403) fail "edge rejects ALLOWED_ORIGIN (/session/service 403): $repush" ;;
        409) fail "edge is not in a service mode (/session/service 409): SALESFORCE_AUTH_MODE differs; $repush" ;;
        500) fail "edge misconfigured (/session/service 500): $repush" ;;
        000) fail "edge /session/service unreachable" ;;
        *) fail "edge /session/service $code" ;;
      esac
    fi

    # /api/config is proxied without a session, with the edge's SPCS_PAT: it reaches the container.
    # In external-oauth the container has no user token, so it answers 401 {"error":...}; an SPCS
    # ingress refusal is a 401 with "responseType":"ERROR_UNAUTHORIZED" and no "error" key.
    code="$(probe -H "Origin: $origin" "$e/api/config")"
    case "$code" in
      200)
        ok "edge reaches the container (/api/config 200): SPCS_BASE and SPCS_PAT work"
        if grep -q "\"authMode\":\"$mode\"" "$body"; then ok "container SALESFORCE_AUTH_MODE=$mode"
        else fail "container auth mode differs from .env SALESFORCE_AUTH_MODE=$mode: recreate the service or edit its spec (docs/salesforce/salesforce-troubleshooting.md)"; fi ;;
      401|403)
        if grep -q 'Forbidden origin' "$body"; then fail "edge rejects ALLOWED_ORIGIN on /api/*: $repush"
        elif [[ "$code" == 401 && "$mode" == external-oauth ]] && grep -q '"error":' "$body" && ! grep -q '"responseType"' "$body"; then
          ok "edge reaches the container (/api/config 401 without a user session, expected in $mode mode)"
        else fail "SPCS ingress refused the edge (/api/config $code): SPCS_PAT drift or expired (mint-svc-pat.sh --apply --replace, then $repush), or AGENTS_SFDC_USER lacks the endpoint role (deploy-spcs.sh grants it)"; fi ;;
      502|503|504|530)
        fail "edge cannot reach SPCS (/api/config $code): SPCS_BASE drift (SHOW ENDPOINTS IN SERVICE ...), or the service is suspended; set SPCS_BASE, then $repush" ;;
      000) fail "edge /api/config unreachable" ;;
      *) fail "edge /api/config $code" ;;
    esac
  fi

  # Snowflake side, read-only (scripts/lib/live-checks.sh).
  if command -v snow >/dev/null; then
    echo "Snowflake${CONN:+ (connection $CONN)}"
    source "${REPO_ROOT}/scripts/lib/live-checks.sh"
    live_snowflake_checks AGENTS_SFDC_USER "$(envval DEFAULT_AGENT_FQN)" AGENTS_SFDC_SVC "${SERVICE:-AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC}"
  else
    warn "snow (Snowflake CLI) not on PATH; Snowflake checks skipped"
  fi
fi
echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
