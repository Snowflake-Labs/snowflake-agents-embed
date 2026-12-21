#!/usr/bin/env bash
# Read-only check of apps/web-sdk/.env. Never prints a value.
#   validate-env.sh [--live] [-c <conn>]
#   --live  also checks the Worker's secret names and probes the edge for drift between .env and what is deployed:
#           /healthz, /session/info (auth mode), /session/* (ALLOWED_EMBED_ORIGINS) and /api/config (SPCS_BASE,
#           SPCS_PAT, the container's auth mode), then runs read-only Snowflake checks (account, the role's agent and
#           endpoint grants, no secret grants, AGENTS_WEBSDK_SVC's network policy). Probes send no credential and mint
#           nothing in the user-token modes.
#   -c      snow connection for --live (default: SNOWFLAKE_CONNECTION in .env)
# VALIDATE_FOR=spcs-create (set by deploy-spcs.sh --create) makes a missing SPCS_BASE a warning.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/web-sdk/.env}"
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/snow.sh"
LIVE=0; CONN="${CONN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) CONN="${2:-}"; [[ -n "$CONN" ]] || { echo "-c needs a value" >&2; exit 2; }; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
need() { [[ -n "$(envval "$1")" ]] && ok "$1" || fail "$1 is missing"; }
minlen() { local v; v="$(envval "$1")"; [[ -z "$v" ]] && return 0; (( ${#v} >= $2 )) && ok "$1 length" || fail "$1 is shorter than $2 chars"; }
bare_https() { [[ -z "$(envval "$1")" || "$(envval "$1")" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] && ok "$1" || fail "$1 must be a bare https origin"; }

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (copy apps/web-sdk/.env.example)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
[[ "$perm" =~ ^[46]00$ ]] && ok ".env permissions $perm" || warn ".env permissions are $perm (chmod 600)"

echo "Core"
need SNOWFLAKE_ACCOUNT
mode="$(envval WEB_SDK_AUTH_MODE)"; mode="${mode:-embedder-jwt}"
case "$mode" in
  embedder-jwt|oidc|pat|keypair-service|local-pat) ok "WEB_SDK_AUTH_MODE=$mode" ;;
  *) fail "WEB_SDK_AUTH_MODE=$mode (expected embedder-jwt|oidc|pat|keypair-service|local-pat)" ;;
esac
[[ "$mode" == local-pat ]] && warn "WEB_SDK_AUTH_MODE=local-pat is local dev only"
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;; *) fail "NETWORK_MODE=$net" ;; esac
ceiling="$(envval WEB_SDK_ACTION_CEILING)"
IFS=',' read -ra kinds <<<"$ceiling"
for k in ${kinds[@]+"${kinds[@]}"}; do
  k="${k// /}"; [[ -z "$k" ]] && continue
  [[ "$k" =~ ^(navigate|openUrl|setFilter|custom:[a-z][A-Za-z0-9_-]{0,31})$ ]] && ok "WEB_SDK_ACTION_CEILING kind $k" \
    || fail "WEB_SDK_ACTION_CEILING kind '$k' (expected navigate, openUrl, setFilter or custom:<name>)"
done

echo "Edge"
# deploy-spcs.sh --create runs before the service (and so its ingress URL) exists; it writes SPCS_BASE itself.
if [[ "${VALIDATE_FOR:-}" == spcs-create && -z "$(envval SPCS_BASE)" ]]; then
  warn "SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"
else
  need SPCS_BASE
fi
need SPCS_PAT; need WEB_SDK_EDGE_URL; bare_https WEB_SDK_EDGE_URL
local_ok="$(envval WEB_SDK_ALLOW_LOCALHOST_ORIGIN)"
embed="$(envval ALLOWED_EMBED_ORIGINS)"
[[ -n "$embed" || "$local_ok" == 1 ]] && ok "ALLOWED_EMBED_ORIGINS" || fail "ALLOWED_EMBED_ORIGINS is missing"
IFS=',' read -ra origins <<<"$embed"
for o in ${origins[@]+"${origins[@]}"}; do
  o="${o// /}"; [[ -z "$o" ]] && continue
  if [[ "$o" =~ ^https://[^/]+$ ]]; then ok "ALLOWED_EMBED_ORIGINS entry $o"
  elif [[ "$local_ok" == 1 && "$o" =~ ^http://(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]]; then warn "ALLOWED_EMBED_ORIGINS entry $o (dev only)"
  else fail "ALLOWED_EMBED_ORIGINS entry '$o' must be a bare https origin (never * or null)"; fi
  [[ "$o" == "$(envval WEB_SDK_EDGE_URL)" ]] && fail "ALLOWED_EMBED_ORIGINS must not list the edge itself ($o)"
done
if [[ "$net" != public ]]; then
  vpc="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -z "$vpc" || "$vpc" == REPLACE_* ]] && fail "SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=$net" || ok SPCS_VPC_SERVICE_ID
fi
minlen EDGE_SESSION_SECRET 32
[[ -z "$(envval EDGE_SESSION_SECRET)" ]] && warn "EDGE_SESSION_SECRET is unset (set-edge-secrets.sh generates it)"

echo "Auth ($mode)"
case "$mode" in
  embedder-jwt)
    need WEB_SDK_JWT_ISSUER; need WEB_SDK_JWT_AUDIENCE
    if [[ -n "$(envval WEB_SDK_JWT_PUBLIC_KEY)" || -n "$(envval WEB_SDK_JWT_JWKS_URL)" ]]; then ok "WEB_SDK_JWT_PUBLIC_KEY or WEB_SDK_JWT_JWKS_URL"
    else fail "embedder-jwt needs WEB_SDK_JWT_PUBLIC_KEY or WEB_SDK_JWT_JWKS_URL (dev-keygen.sh writes a dev key)"; fi
    jwks="$(envval WEB_SDK_JWT_JWKS_URL)"
    [[ -z "$jwks" || "$jwks" =~ ^https:// ]] || fail "WEB_SDK_JWT_JWKS_URL must be https"
    ttl="$(envval WEB_SDK_JWT_MAX_TTL_S)"
    if [[ -n "$ttl" ]]; then
      [[ "$ttl" =~ ^[0-9]+$ ]] && (( ttl >= 60 && ttl <= 3600 )) && ok "WEB_SDK_JWT_MAX_TTL_S=$ttl" || fail "WEB_SDK_JWT_MAX_TTL_S must be 60..3600"
    fi ;;
  oidc)
    need WEB_SDK_OIDC_ISSUER; need WEB_SDK_OIDC_AUDIENCE
    iss="$(envval WEB_SDK_OIDC_ISSUER)"
    [[ -z "$iss" || "$iss" =~ ^https:// ]] || fail "WEB_SDK_OIDC_ISSUER must be https" ;;
  pat|keypair-service|local-pat)
    need WEB_SDK_SHARED_SECRET; minlen WEB_SDK_SHARED_SECRET 32 ;;
esac
case "$mode" in
  pat) need SNOWFLAKE_PAT ;;
  keypair-service)
    need SNOWFLAKE_USER
    [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]] && ok SNOWFLAKE_PRIVATE_KEY || fail "SNOWFLAKE_PRIVATE_KEY (or _FILE) is missing" ;;
    # WEB_SDK_ALLOW_KEYPAIR=1 is a container env var; deploy-spcs.sh --create adds it to the spec.
  embedder-jwt|oidc)
    [[ -n "$(envval SNOWFLAKE_PAT)" ]] && warn "SNOWFLAKE_PAT is set in $mode mode: the server then also requires WEB_SDK_SHARED_SECRET (>= 32 chars)" ;;
esac
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] && warn "ALLOW_INSECURE_AUTH_MODE=1 (dev only)"
[[ "$local_ok" == 1 ]] && warn "WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1 (dev only)"

echo "Tenancy"
tenants="$(envval WEB_SDK_TENANTS)"
if [[ -z "$tenants" ]]; then ok "single tenant (WEB_SDK_TENANTS unset)"
else
  [[ "$mode" == embedder-jwt || "$mode" == oidc ]] || fail "WEB_SDK_TENANTS needs embedder-jwt or oidc (service modes have no tenant claim)"
  claim="$(envval WEB_SDK_TENANT_CLAIM)"
  [[ -z "$claim" || "$claim" =~ ^[A-Za-z0-9_:./-]{1,128}$ ]] && ok "WEB_SDK_TENANT_CLAIM" || fail "WEB_SDK_TENANT_CLAIM is not a valid claim name"
  # Python prints one "ok|warn|fail<TAB>message" line per check; values are tenant names and origins, never secrets.
  while IFS=$'\t' read -r level msg; do
    case "$level" in ok) ok "$msg" ;; warn) warn "$msg" ;; *) fail "$msg" ;; esac
  done < <(TENANTS="$tenants" EMBED="$embed" python3 - <<'PY'
import json, os, re
try:
    t = json.loads(os.environ["TENANTS"])
except ValueError:
    print("fail\tWEB_SDK_TENANTS is not JSON"); raise SystemExit
if not isinstance(t, dict) or not t:
    print("fail\tWEB_SDK_TENANTS must be a non-empty JSON object"); raise SystemExit
embed = {o.strip() for o in os.environ["EMBED"].split(",") if o.strip()}
for name, v in t.items():
    if not re.fullmatch(r"[a-z0-9_-]{1,64}", name):
        print(f"fail\ttenant '{name}' must match ^[a-z0-9_-]{{1,64}}$"); continue
    v = v if isinstance(v, dict) else {}
    role = v.get("role")
    if not isinstance(role, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$]{0,254}", role):
        print(f"fail\ttenant {name}: role must be a Snowflake role name")
    agents = v.get("agents")
    if not isinstance(agents, list) or not agents or not all(isinstance(a, str) and re.fullmatch(r"[^.\s]+\.[^.\s]+\.[^.\s]+", a) for a in agents):
        print(f"fail\ttenant {name}: agents must be a non-empty list of DB.SCHEMA.AGENT")
    origins = v.get("origins")
    if origins is None:
        print(f"ok\ttenant {name}: no origins (any ALLOWED_EMBED_ORIGINS entry)")
    elif not isinstance(origins, list) or not origins:
        print(f"fail\ttenant {name}: origins must be a non-empty list")
    else:
        extra = [o for o in origins if o not in embed]
        if extra:
            print(f"fail\ttenant {name}: origins not in ALLOWED_EMBED_ORIGINS: {', '.join(map(str, extra))}")
        else:
            print(f"ok\ttenant {name}: origins are a subset of ALLOWED_EMBED_ORIGINS")
PY
)
fi

if (( LIVE )); then
  echo "Live"
  # Worker secret names (Cloudflare edge only; a Node edge has no Worker).
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-web-sdk}"
  wenv=(); [[ "$net" == public ]] || wenv=(--env privatelink)
  repush="bash apps/web-sdk/scripts/set-edge-secrets.sh --$net"
  names="$(cd "${REPO_ROOT}/packages/web-sdk-edge" && npx wrangler secret list --name "$worker" ${wenv[@]+"${wenv[@]}"} 2>/dev/null || true)"
  if [[ "$names" == *'"name"'* ]]; then
    expect=(SPCS_BASE SPCS_PAT ALLOWED_EMBED_ORIGINS WEB_SDK_AUTH_MODE EDGE_SESSION_SECRET)
    case "$mode" in
      embedder-jwt) expect+=(WEB_SDK_JWT_ISSUER WEB_SDK_JWT_AUDIENCE) ;;
      oidc) expect+=(WEB_SDK_OIDC_ISSUER WEB_SDK_OIDC_AUDIENCE) ;;
      pat|keypair-service) expect+=(WEB_SDK_SHARED_SECRET) ;;
    esac
    [[ -n "$tenants" ]] && expect+=(WEB_SDK_TENANTS)
    for k in "${expect[@]}"; do
      [[ "$names" == *"\"$k\""* ]] && ok "Worker secret $k" || fail "Worker $worker has no secret $k: $repush"
    done
  else
    warn "could not list secrets of Worker $worker (Node edge, not logged in to wrangler, or wrong EDGE_WORKER_NAME); skipped"
  fi

  edge="$(envval WEB_SDK_EDGE_URL)"
  if [[ -z "$edge" ]]; then fail "WEB_SDK_EDGE_URL is required for --live"
  else
    e="${edge%/}"
    parent="${embed%%,*}"; parent="${parent// /}"
    probe() { local c; c="$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$@" 2>/dev/null || true)"; printf '%s' "${c:-000}"; }
    body="$(mktemp)"; trap 'rm -f "$body"' EXIT
    # The SPA is same-origin with the edge: probes present the edge's own Origin, as the iframe does.
    same=(-H "Origin: $e" -H 'Sec-Fetch-Site: same-origin')

    code="$(probe "$e/healthz")"
    [[ "$code" == 200 ]] && ok "edge /healthz $code" || fail "edge /healthz $code (WEB_SDK_EDGE_URL wrong or edge down)"

    code="$(probe "$e/session/info")"
    if [[ "$code" == 200 ]] && grep -q "\"mode\":\"$mode\"" "$body"; then ok "edge WEB_SDK_AUTH_MODE=$mode"
    elif [[ "$code" == 200 ]]; then fail "edge auth mode differs from .env WEB_SDK_AUTH_MODE=$mode: $repush"
    else fail "edge /session/info $code"; fi

    case "$mode" in embedder-jwt) route=/session/jwt ;; oidc) route=/session/oidc ;; *) route=/session/service ;; esac
    # No token: a user-token mode answers 401 (invalid token) after the origin checks pass and mints nothing.
    code="$(probe -X POST "${same[@]}" -H 'Content-Type: application/json' --data "{\"parentOrigin\":\"$parent\"}" "$e$route")"
    case "$code" in
      200|401) ok "edge $route admits ALLOWED_EMBED_ORIGINS entry $parent ($code)" ;;
      403) if grep -q 'parent origin' "$body"; then fail "edge rejects $parent ($route 403): the Worker's ALLOWED_EMBED_ORIGINS differs; $repush"
           else fail "edge rejects its own origin ($route 403): WEB_SDK_EDGE_URL is not the edge's public origin"; fi ;;
      409) fail "edge is not in $mode mode ($route 409): WEB_SDK_AUTH_MODE differs; $repush" ;;
      500) fail "edge misconfigured ($route 500): SPCS_BASE, SPCS_PAT, EDGE_SESSION_SECRET or the mode's keys missing; $repush" ;;
      000) fail "edge $route unreachable" ;;
      *) fail "edge $route $code" ;;
    esac

    # /api/config is proxied without a session, with the edge's SPCS_PAT: it reaches the container.
    # In a user-token mode the container has no token, so it answers 401 {"error":...}; an SPCS
    # ingress refusal is a 401 with "responseType":"ERROR_UNAUTHORIZED" and no "error" key.
    code="$(probe "${same[@]}" "$e/api/config")"
    case "$code" in
      200)
        ok "edge reaches the container (/api/config 200): SPCS_BASE and SPCS_PAT work"
        if grep -q "\"authMode\":\"$mode\"" "$body"; then ok "container WEB_SDK_AUTH_MODE=$mode"
        else fail "container auth mode differs from .env WEB_SDK_AUTH_MODE=$mode: recreate the service or edit its spec (docs/web-sdk/web-sdk-troubleshooting.md)"; fi ;;
      401|403)
        if grep -q 'Forbidden origin' "$body"; then fail "edge rejects its own origin on /api/*: WEB_SDK_EDGE_URL is not the edge's public origin"
        elif [[ "$code" == 401 && ( "$mode" == embedder-jwt || "$mode" == oidc ) ]] && grep -q '"error":' "$body" && ! grep -q '"responseType"' "$body"; then
          ok "edge reaches the container (/api/config 401 without a user session, expected in $mode mode)"
        else fail "SPCS ingress refused the edge (/api/config $code): SPCS_PAT drift or expired, or AGENTS_WEBSDK_SVC lacks the service role; mint a PAT, set SPCS_PAT, then $repush"; fi ;;
      502|503|504|530)
        fail "edge cannot reach SPCS (/api/config $code): SPCS_BASE drift (SHOW ENDPOINTS IN SERVICE ...), or the service is suspended; set SPCS_BASE, then $repush" ;;
      000) fail "edge /api/config unreachable" ;;
      *) fail "edge /api/config $code" ;;
    esac
  fi

  echo "Snowflake (read-only)"
  if command -v snow >/dev/null && command -v python3 >/dev/null; then
    source "${REPO_ROOT}/scripts/lib/live-checks.sh"
    # AGENTS_WEBSDK_USER: the PAT's ROLE_RESTRICTION and the role deploy-spcs.sh --create grants the endpoint to.
    live_snowflake_checks AGENTS_WEBSDK_USER "$(envval DEFAULT_AGENT_FQN)" AGENTS_WEBSDK_SVC AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK
  else
    warn "snow or python3 not on PATH; Snowflake checks skipped"
  fi
fi
echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
