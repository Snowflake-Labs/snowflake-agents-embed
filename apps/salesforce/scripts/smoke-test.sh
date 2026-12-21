#!/usr/bin/env bash
# Read-only post-deploy check: edge /healthz, unauthenticated /api, session mint gating, CORS for the Visualforce
# origin, hardening probes and (with CONN, SNOWFLAKE_CONNECTION or SERVICE, and snow) service READY. The edge serves no pages.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/snow.sh"
EDGE="${SALESFORCE_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval SALESFORCE_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: SALESFORCE_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
ORIGIN="${ALLOWED_ORIGIN_PROBE:-}"
[[ -z "$ORIGIN" && -f "$ENV_FILE" ]] && ORIGIN="$(envval ALLOWED_ORIGIN | cut -d, -f1 | tr -d ' ')"
FAILS=0
ok()   { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
status() { curl -sS -o /dev/null -w '%{http_code}' "$@" || true; }

# A freshly deployed Worker (and each secret put) reaches Cloudflare unevenly for a while.
# Wait (SMOKE_WAIT_S, default 120) for 4 consecutive clean probes.
streak=0
for _ in $(seq 1 $(( ${SMOKE_WAIT_S:-120} / 3 ))); do
  if [[ "$(curl -sS --max-time 5 "$EDGE/healthz" 2>/dev/null || true)" == "ok" \
     && "$(status --max-time 5 -H 'Origin: https://evil.example' "$EDGE/api/config")" == "403" ]]; then
    streak=$((streak + 1)); [[ "$streak" -ge 4 ]] && break
  else streak=0; fi
  sleep 3
done
body="$(curl -sS "$EDGE/healthz" || true)"
[[ "$(status "$EDGE/healthz")" == "200" && "$body" == "ok" ]] && ok "/healthz from the edge" || fail "/healthz did not return the edge body (got: ${body:0:60})"
code="$(status "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "unauthenticated /api/agents $code" || fail "unauthenticated /api/agents $code"
code="$(status -H 'Origin: https://evil.example' "$EDGE/api/config")"
[[ "$code" == "403" ]] && ok "foreign Origin rejected $code" || fail "foreign Origin got $code (want 403)"
code="$(status -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' -d '{"jwt":"x"}' "$EDGE/session/jwt")"
[[ "$code" == "403" ]] && ok "/session/jwt from a foreign Origin $code" || fail "/session/jwt foreign Origin got $code (want 403)"
if [[ -n "$ORIGIN" ]]; then
  hdr="$(curl -sS -o /dev/null -D - -H "Origin: $ORIGIN" "$EDGE/api/config" || true)"
  grep -qi "^access-control-allow-origin: $ORIGIN" <<<"$hdr" && ok "CORS allows $ORIGIN" || fail "CORS does not allow $ORIGIN"
  code="$(status -X POST -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{"jwt":"not.a.jwt"}' "$EDGE/session/jwt")"
  [[ "$code" == "400" || "$code" == "401" || "$code" == "404" ]] && ok "/session/jwt rejects a junk JWT ($code)" || fail "/session/jwt junk JWT got $code (want 400/401)"
fi
hdr="$(curl -sSI "$EDGE/healthz" | tr -d '\r')"
csp="$(grep -i '^content-security-policy:' <<<"$hdr" || true)"
[[ "$csp" == *frame-ancestors* ]] && ok "CSP frame-ancestors present" || fail "CSP frame-ancestors missing"
[[ "$csp" == *localhost* ]] && fail "CSP allows localhost" || ok "CSP has no localhost"
grep -qi '^strict-transport-security:' <<<"$hdr" && ok "HSTS present" || fail "HSTS missing"
# --- edge hardening ---
code="$(status "$EDGE/api/token")"; [[ "$code" == "404" ]] && ok "/api/token is 404" || fail "/api/token got $code (want 404)"
code="$(status "$EDGE/api/%2e%2e/api/token")"; [[ "$code" == "404" || "$code" == "400" ]] && ok "encoded traversal to /api/token blocked ($code)" || fail "encoded /api/token traversal got $code"
code="$(status -X POST -H 'Content-Length: 99999999' -H "Origin: ${ORIGIN:-https://x.example}" "$EDGE/api/agent/run")"
[[ "$code" == "413" || "$code" == "400" || "$code" == "401" || "$code" == "403" ]] && ok "oversize body rejected ($code)" || fail "oversize body got $code"
code="$(status -H 'Authorization: Bearer junk.token.value' "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "junk Bearer $code" || fail "junk Bearer got $code (want 401/403)"

# snow_sql uses CONN, else SNOWFLAKE_CONNECTION from .env, else snow's default connection.
if [[ -n "$(snow_conn)" || -n "${SERVICE:-}" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC}"
  st="$(snow_sql -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  grep -q READY <<<"$st" && ok "service $svc READY" || fail "service $svc not READY"
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
