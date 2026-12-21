#!/usr/bin/env bash
# Read-only post-deploy check: edge /healthz, session gating (400/401/403), the JWKS in external-oauth mode, CORS for
# ALLOWED_ORIGIN, /api/config through to the container, /embed/ framing (frame-ancestors lists ALLOWED_ORIGIN, every other
# path 'none'), hardening probes, the SAP system's ICF service (answers 403 to a caller without the header) and, with
# snow and a connection (CONN, else SNOWFLAKE_CONNECTION in .env) or SERVICE, service READY. Sends no credential and mints nothing.
#   SAP_EDGE_URL=https://edge.example smoke-test.sh     (or set SAP_EDGE_URL in apps/sap/.env)
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/snow.sh"
EDGE="${SAP_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval SAP_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: SAP_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
ORIGIN="${ALLOWED_ORIGIN_PROBE:-}"
[[ -z "$ORIGIN" && -f "$ENV_FILE" ]] && ORIGIN="$(envval ALLOWED_ORIGIN | cut -d, -f1 | tr -d ' ')"
MODE="${SAP_AUTH_MODE:-}"
[[ -z "$MODE" && -f "$ENV_FILE" ]] && MODE="$(envval SAP_AUTH_MODE)"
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
# /session/jwt takes only a browser on the edge's own origin (Origin = edge, Sec-Fetch-Site same-origin).
mint() { status -X POST -H "Origin: $EDGE" -H "Sec-Fetch-Site: ${SITE:-same-origin}" -H 'Content-Type: application/json' -d "$1" "$EDGE/session/jwt"; }
PO="${ORIGIN:-https://x.example}"
code="$(mint '{bad')"
[[ "$code" == "400" ]] && ok "/session/jwt with a malformed body $code" || fail "/session/jwt malformed body got $code (want 400)"
code="$(SITE=cross-site mint "{\"token\":\"junk.token.value\",\"parentOrigin\":\"$PO\"}")"
[[ "$code" == "403" ]] && ok "/session/jwt cross-site $code" || fail "/session/jwt cross-site got $code (want 403)"
want=401; [[ "$MODE" == external-oauth ]] || want=409
code="$(mint "{\"token\":\"junk.token.value\",\"parentOrigin\":\"$PO\"}")"
[[ "$code" == "$want" ]] && ok "/session/jwt with a junk ABAP token $code" || fail "/session/jwt junk token got $code (want $want; 500 = misconfigured)"
code="$(status "$EDGE/session/jwt")"
[[ "$code" == "405" ]] && ok "GET /session/jwt $code" || fail "GET /session/jwt got $code (want 405)"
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

# --- /api origin policy ---
# The chat runs in an iframe served by the edge, so its /api calls are same-origin; the SAP origin never calls /api itself.
SAME=(-H "Origin: $EDGE" -H 'Sec-Fetch-Site: same-origin')
code="$(status -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST' "$EDGE/api/agent/run")"
[[ "$code" == "403" ]] && ok "preflight from a foreign Origin $code" || fail "preflight from a foreign Origin got $code (want 403)"
if [[ -n "$ORIGIN" ]]; then
  code="$(status -H "Origin: $ORIGIN" -H 'Sec-Fetch-Site: cross-site' "$EDGE/api/config")"
  [[ "$code" == "403" ]] && ok "the SAP origin cannot call /api cross-site $code" || fail "SAP origin /api/config got $code (want 403)"
fi
hdr="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "${SAME[@]}" "$EDGE/api/config" 2>/dev/null || true)"
if [[ "$MODE" == external-oauth ]]; then
  # Sessionless, the container needs a user token: its own 401 ({"error":...}) proves ingress, PAT and shared secret.
  # An ingress refusal is a 401 with {"detail":...} (network policy or PAT).
  body="$(curl -sS --max-time 15 "${SAME[@]}" "$EDGE/api/config" 2>/dev/null || true)"
  if [[ "$hdr" == "401" && "$body" == *'"error"'* ]]; then ok "/api/config reaches the container (401 without a user session)"
  else fail "/api/config got $hdr ${body:0:120} (want the container's 401; check SPCS_BASE, SPCS_PAT, the PAT user's network policy)"; fi
else
  [[ "$hdr" == "200" ]] && ok "/api/config reaches the container 200" || fail "/api/config got $hdr (want 200; check SPCS_BASE, SPCS_PAT, SAP_SHARED_SECRET)"
fi

# --- headers and hardening ---
hdr="$(curl -sSI --max-time 15 "$EDGE/healthz" | tr -d '\r')"
csp="$(grep -i '^content-security-policy:' <<<"$hdr" || true)"
[[ "$csp" == *"frame-ancestors 'none'"* ]] && ok "CSP frame-ancestors 'none' outside /embed/" || fail "CSP frame-ancestors 'none' missing on /healthz"
if [[ -n "$ORIGIN" ]]; then
  ehdr="$(curl -sSI --max-time 15 "$EDGE/embed/?inst=$ORIGIN" | tr -d '\r' || true)"
  ecsp="$(grep -i '^content-security-policy:' <<<"$ehdr" || true)"
  [[ "$ecsp" == *"frame-ancestors"*"$ORIGIN"* ]] && ok "/embed/ frame-ancestors lists $ORIGIN" || fail "/embed/ frame-ancestors does not list $ORIGIN (${ecsp:0:100})"
  [[ "$ecsp" != *"frame-ancestors 'none'"* ]] && ok "/embed/ is frameable" || fail "/embed/ sends frame-ancestors 'none'"
fi
grep -qi '^strict-transport-security:' <<<"$hdr" && ok "HSTS present" || fail "HSTS missing"
code="$(status "$EDGE/api/token")"; [[ "$code" == "404" ]] && ok "/api/token is 404" || fail "/api/token got $code (want 404)"
code="$(status "$EDGE/api/%2e%2e/api/token")"; [[ "$code" == "404" || "$code" == "400" ]] && ok "encoded traversal to /api/token blocked ($code)" || fail "encoded /api/token traversal got $code"
code="$(status -X POST -H 'Content-Length: 99999999' -H "Origin: ${ORIGIN:-https://x.example}" "$EDGE/api/agent/run")"
[[ "$code" == "413" || "$code" == "400" || "$code" == "401" || "$code" == "403" ]] && ok "oversize body rejected ($code)" || fail "oversize body got $code"
code="$(status "$EDGE/")"; [[ "$code" == "404" ]] && ok "no page at / ($code)" || fail "/ got $code (want 404: only /embed/ is served)"

if [[ -n "$(snow_conn)" || -n "${SERVICE:-}" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP}"
  st="$(snow_sql -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  grep -q READY <<<"$st" && ok "service $svc READY" || fail "service $svc not READY"
fi
# --- the SAP system (no credential: the ICF service must refuse a caller that lacks the custom header) ---
SAPURL=""; [[ -f "$ENV_FILE" ]] && SAPURL="$(envval SAP_BASE_URL)"
if [[ -n "$SAPURL" ]]; then
  tls=(); [[ "$(envval SAP_INSECURE_TLS)" == 1 ]] && tls=(-k)
  code="$(curl -sS ${tls[@]+"${tls[@]}"} -o /dev/null -w '%{http_code}' --max-time 20 "$SAPURL/sap/bc/zsfagents/config?sap-client=$(envval SAP_CLIENT)" || true)"
  if [[ "$code" == "401" || "$code" == "403" ]]; then ok "ICF /sap/bc/zsfagents/config without credentials $code"
  elif [[ "$code" == "000" ]]; then fail "ICF /config did not answer (timeout: this machine's egress IP is probably not on the SAP system's allowlist, or the system is stopped)"
  else fail "ICF /config without credentials got $code (want 401 or 403; 404 = node missing)"; fi
else
  echo "  skip  ICF check (SAP_BASE_URL unset)"
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
