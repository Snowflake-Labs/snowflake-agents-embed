#!/usr/bin/env bash
# Read-only post-deploy check: edge /healthz, session and event gating (401/403), the JWKS in external-oauth mode,
# CORS (preflight and response) for ALLOWED_ORIGIN, /api/config through to the container, hardening probes and (with
# CONN, SERVICE or SNOWFLAKE_CONNECTION and snow) service READY. Sends no credential and mints nothing. The edge serves no pages.
#   JIRA_EDGE_URL=https://edge.example smoke-test.sh     (or set JIRA_EDGE_URL in apps/jira/.env)
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/snow.sh"
EDGE="${JIRA_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval JIRA_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: JIRA_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
ORIGIN="${ALLOWED_ORIGIN_PROBE:-}"
[[ -z "$ORIGIN" && -f "$ENV_FILE" ]] && ORIGIN="$(envval ALLOWED_ORIGIN | cut -d, -f1 | tr -d ' ')"
MODE="${JIRA_AUTH_MODE:-}"
[[ -z "$MODE" && -f "$ENV_FILE" ]] && MODE="$(envval JIRA_AUTH_MODE)"
MODE="${MODE:-external-oauth}"
FAILS=0
ok()   { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
status() { curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$@" || true; }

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
body="$(curl -sS --max-time 15 "$EDGE/healthz" || true)"
[[ "$(status "$EDGE/healthz")" == "200" && "$body" == "ok" ]] && ok "/healthz from the edge" || fail "/healthz did not return the edge body (got: ${body:0:60})"

# --- gating ---
code="$(status -H "Origin: ${ORIGIN:-https://x.example}" "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "/api/agents without a session $code" || fail "/api/agents without a session got $code (want 401)"
code="$(status -H 'Origin: https://evil.example' "$EDGE/api/config")"
[[ "$code" == "403" ]] && ok "foreign Origin rejected $code" || fail "foreign Origin got $code (want 403)"
code="$(status -X POST -H 'Content-Type: application/json' -d '{}' "$EDGE/session/forge")"
[[ "$code" == "401" ]] && ok "/session/forge without a Forge token $code" || fail "/session/forge without a Forge token got $code (want 401; 500 = misconfigured)"
code="$(status -X POST -H 'Authorization: Bearer junk.token.value' -H 'Content-Type: application/json' -d '{}' "$EDGE/session/forge")"
[[ "$code" == "401" ]] && ok "/session/forge with a junk token $code" || fail "/session/forge junk token got $code (want 401)"
code="$(status -X POST -H 'Authorization: Bearer junk.token.value' -H 'Content-Type: application/json' -d '{}' "$EDGE/api/jira/events")"
[[ "$code" == "401" ]] && ok "/api/jira/events with a junk token $code" || fail "/api/jira/events junk token got $code (want 401)"
code="$(status -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' -d '{}' "$EDGE/api/jira/events")"
[[ "$code" == "403" ]] && ok "/api/jira/events from a browser Origin $code" || fail "/api/jira/events with an Origin got $code (want 403)"
code="$(status -H "Origin: ${ORIGIN:-https://x.example}" -H 'X-Edge-Session: junk' "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "junk X-Edge-Session $code" || fail "junk X-Edge-Session got $code (want 401)"

# --- External OAuth JWKS ---
jwks="$(curl -sS --max-time 15 -w '\n%{http_code}' "$EDGE/.well-known/jwks.json" || true)"
code="${jwks##*$'\n'}"
if [[ "$MODE" == external-oauth ]]; then
  [[ "$code" == "200" && "$jwks" == *'"keys"'* && "$jwks" == *'"kty":"RSA"'* ]] && ok "JWKS publishes an RSA key" || fail "JWKS got $code (want 200 with an RSA key)"
  [[ "$jwks" == *'"d":'* ]] && fail "JWKS leaks private key material" || ok "JWKS has no private members"
else
  [[ "$code" == "404" ]] && ok "no JWKS in $MODE mode" || fail "JWKS got $code in $MODE mode (want 404)"
fi

# --- CORS ---
if [[ -n "$ORIGIN" ]]; then
  hdr="$(curl -sS -o /dev/null -D - --max-time 15 -X OPTIONS -H "Origin: $ORIGIN" -H 'Access-Control-Request-Method: POST' \
    -H 'Access-Control-Request-Headers: content-type,x-edge-session' "$EDGE/api/agent/run" | tr -d '\r' || true)"
  grep -qE '^HTTP/[0-9.]+ 204' <<<"$hdr" && ok "CORS preflight for $ORIGIN 204" || fail "CORS preflight for $ORIGIN did not return 204"
  grep -qi "^access-control-allow-origin: $ORIGIN\$" <<<"$hdr" && ok "preflight allows $ORIGIN" || fail "preflight does not allow $ORIGIN"
  grep -qi '^access-control-allow-headers:.*x-edge-session' <<<"$hdr" && ok "preflight allows X-Edge-Session" || fail "preflight does not allow X-Edge-Session"
  code="$(status -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST' "$EDGE/api/agent/run")"
  [[ "$code" == "403" ]] && ok "preflight from a foreign Origin $code" || fail "preflight from a foreign Origin got $code (want 403)"
  hdr="$(curl -sS -o /dev/null -D - --max-time 15 -w '%{http_code}' -H "Origin: $ORIGIN" "$EDGE/api/config" | tr -d '\r' || true)"
  grep -qi "^access-control-allow-origin: $ORIGIN\$" <<<"$hdr" && ok "/api/config CORS allows $ORIGIN" || fail "/api/config CORS does not allow $ORIGIN"
  if [[ "$MODE" == external-oauth ]]; then
    # Sessionless, the container needs a user token: its own 401 ({"error":...}) proves ingress, PAT and shared secret.
    # An ingress refusal is a 401 with {"detail":...} (network policy or PAT).
    body="$(curl -sS --max-time 15 -H "Origin: $ORIGIN" "$EDGE/api/config" 2>/dev/null || true)"
    if [[ "${hdr##*$'\n'}" == "401" && "$body" == *'"error"'* ]]; then ok "/api/config reaches the container (401 without a user session)"
    else fail "/api/config got ${hdr##*$'\n'} ${body:0:120} (want the container's 401; check SPCS_BASE, SPCS_PAT, the PAT user's network policy)"; fi
  else
    [[ "${hdr##*$'\n'}" == "200" ]] && ok "/api/config reaches the container 200" || fail "/api/config got ${hdr##*$'\n'} (want 200; check SPCS_BASE, SPCS_PAT, JIRA_SHARED_SECRET)"
  fi
else
  fail "no ALLOWED_ORIGIN to probe CORS with (set it in .env or ALLOWED_ORIGIN_PROBE)"
fi

# --- headers and hardening ---
hdr="$(curl -sSI --max-time 15 "$EDGE/healthz" | tr -d '\r')"
csp="$(grep -i '^content-security-policy:' <<<"$hdr" || true)"
[[ "$csp" == *"frame-ancestors 'none'"* ]] && ok "CSP frame-ancestors 'none'" || fail "CSP frame-ancestors 'none' missing"
grep -qi '^strict-transport-security:' <<<"$hdr" && ok "HSTS present" || fail "HSTS missing"
code="$(status "$EDGE/api/token")"; [[ "$code" == "404" ]] && ok "/api/token is 404" || fail "/api/token got $code (want 404)"
code="$(status "$EDGE/api/%2e%2e/api/token")"; [[ "$code" == "404" || "$code" == "400" ]] && ok "encoded traversal to /api/token blocked ($code)" || fail "encoded /api/token traversal got $code"
code="$(status -X POST -H 'Content-Length: 99999999' -H "Origin: ${ORIGIN:-https://x.example}" "$EDGE/api/agent/run")"
[[ "$code" == "413" || "$code" == "400" || "$code" == "401" || "$code" == "403" ]] && ok "oversize body rejected ($code)" || fail "oversize body got $code"
code="$(status "$EDGE/")"; [[ "$code" == "404" ]] && ok "no page at / ($code)" || fail "/ got $code (want 404: the edge serves no pages)"

# snow_sql uses CONN, else SNOWFLAKE_CONNECTION from .env, else the default connection.
if [[ -n "${CONN:-}" || -n "${SERVICE:-}" || -n "$(snow_conn)" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA}"
  st="$(snow_sql -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  grep -q READY <<<"$st" && ok "service $svc READY" || fail "service $svc not READY"
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
