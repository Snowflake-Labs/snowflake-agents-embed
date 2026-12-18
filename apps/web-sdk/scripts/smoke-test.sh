#!/usr/bin/env bash
# Read-only post-deploy check: edge /healthz, /session/info, same-origin-only /api and /session, mint gating on the
# parent origin, framing CSP (/embed/ framed by ALLOWED_EMBED_ORIGINS only), public /sdk.js, hardening probes and
# (with CONN/SERVICE and snow) service READY.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
source "$ROOT/scripts/lib/env.sh"
EDGE="${WEB_SDK_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval WEB_SDK_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: WEB_SDK_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
EMBED="${EMBED_ORIGIN_PROBE:-}"
[[ -z "$EMBED" && -f "$ENV_FILE" ]] && EMBED="$(envval ALLOWED_EMBED_ORIGINS | cut -d, -f1 | tr -d ' ')"
FAILS=0
ok()   { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
status() { curl -sS -o /dev/null -w '%{http_code}' "$@" || true; }
# What the iframe sends: same-origin fetch from the edge's own page.
SAME=(-H "Origin: $EDGE" -H 'Sec-Fetch-Site: same-origin')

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
info="$(curl -sS "$EDGE/session/info" || true)"
mode="$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("mode",""))' <<<"$info" 2>/dev/null || true)"
[[ -n "$mode" ]] && ok "/session/info mode $mode" || fail "/session/info returned no mode (got: ${info:0:60})"
case "$mode" in embedder-jwt) mint=/session/jwt ;; oidc) mint=/session/oidc ;; *) mint=/session/service ;; esac
code="$(status "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "unauthenticated /api/agents $code" || fail "unauthenticated /api/agents $code"
code="$(status -H 'Origin: https://evil.example' "$EDGE/api/config")"
[[ "$code" == "403" ]] && ok "foreign Origin on /api rejected $code" || fail "foreign Origin on /api got $code (want 403)"
code="$(status -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' -d '{"parentOrigin":"https://evil.example"}' "$EDGE$mint")"
[[ "$code" == "403" ]] && ok "$mint from a foreign Origin $code" || fail "$mint foreign Origin got $code (want 403)"
code="$(status -X POST "${SAME[@]}" -H 'Content-Type: application/json' -d '{"parentOrigin":"https://evil.example","token":"a.b.c"}' "$EDGE$mint")"
[[ "$code" == "403" ]] && ok "$mint refuses an unlisted parent origin $code" || fail "$mint unlisted parent origin got $code (want 403)"
if [[ -n "$EMBED" && "$mint" != /session/service ]]; then
  code="$(status -X POST "${SAME[@]}" -H 'Content-Type: application/json' -d "{\"parentOrigin\":\"$EMBED\",\"token\":\"not.a.jwt\"}" "$EDGE$mint")"
  [[ "$code" == "400" || "$code" == "401" ]] && ok "$mint rejects a junk token ($code)" || fail "$mint junk token got $code (want 400/401)"
fi
hdr="$(curl -sSI "$EDGE/healthz" | tr -d '\r')"
csp="$(grep -i '^content-security-policy:' <<<"$hdr" || true)"
[[ "$csp" == *"frame-ancestors 'none'"* ]] && ok "/healthz CSP frame-ancestors 'none'" || fail "/healthz CSP is not frame-ancestors 'none'"
grep -qi '^strict-transport-security:' <<<"$hdr" && ok "HSTS present" || fail "HSTS missing"
ehdr="$(curl -sS -o /dev/null -D - "$EDGE/embed/" | tr -d '\r')"
ecsp="$(grep -i '^content-security-policy:' <<<"$ehdr" || true)"
if [[ -n "$EMBED" ]]; then
  [[ "$ecsp" == *"frame-ancestors"*"$EMBED"* ]] && ok "/embed/ framable by $EMBED" || fail "/embed/ CSP does not list $EMBED"
fi
[[ "$ecsp" == *localhost* ]] && fail "/embed/ CSP allows localhost" || ok "/embed/ CSP has no localhost"
[[ "$ecsp" == *"frame-ancestors *"* ]] && fail "/embed/ CSP allows any ancestor" || ok "/embed/ CSP is not a wildcard"
shdr="$(curl -sS -o /dev/null -D - -H 'Origin: https://any.example' "$EDGE/sdk.js" | tr -d '\r')"
grep -q '^HTTP/[0-9.]* 200' <<<"$shdr" && ok "/sdk.js 200" || fail "/sdk.js not 200"
grep -qi '^access-control-allow-origin: \*' <<<"$shdr" && ok "/sdk.js CORS *" || fail "/sdk.js missing Access-Control-Allow-Origin *"
# --- edge hardening ---
code="$(status "$EDGE/api/token")"; [[ "$code" == "404" ]] && ok "/api/token is 404" || fail "/api/token got $code (want 404)"
code="$(status "$EDGE/api/%2e%2e/api/token")"; [[ "$code" == "404" || "$code" == "400" ]] && ok "encoded traversal to /api/token blocked ($code)" || fail "encoded /api/token traversal got $code"
code="$(status -X POST -H 'Content-Length: 99999999' "${SAME[@]}" "$EDGE/api/agent/run")"
[[ "$code" == "413" || "$code" == "400" || "$code" == "401" || "$code" == "403" ]] && ok "oversize body rejected ($code)" || fail "oversize body got $code"
code="$(status -H 'Authorization: Bearer junk.token.value' "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "junk Bearer $code" || fail "junk Bearer got $code (want 401/403)"

if [[ -n "${CONN:-}" || -n "${SERVICE:-}" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK}"
  st="$(snow sql ${CONN:+-c "$CONN"} --enable-templating none -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  grep -q READY <<<"$st" && ok "service $svc READY" || fail "service $svc not READY"
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
