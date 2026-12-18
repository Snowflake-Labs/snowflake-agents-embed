#!/usr/bin/env bash
# Read-only post-deploy check of the ServiceNow stack: edge /healthz, /session/info mode, /embed/ framed only by the
# instance, unauthenticated /api, cross-origin refusals, hardening probes, (with CONN/SERVICE and snow) service READY,
# and (with an OAuth client in .env) the instance's /api/<scope>/agents/config. Mints nothing.
#   smoke-test.sh [EDGE_URL]
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
EDGE="${SERVICENOW_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval SERVICENOW_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: SERVICENOW_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
INST="${SERVICENOW_INSTANCE_URL:-}"
[[ -z "$INST" && -f "$ENV_FILE" ]] && INST="$(envval SERVICENOW_INSTANCE_URL)"
INST="${INST%/}"
MODE="${SERVICENOW_AUTH_MODE:-}"
[[ -z "$MODE" && -f "$ENV_FILE" ]] && MODE="$(envval SERVICENOW_AUTH_MODE)"
FAILS=0
ok()   { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
status() { curl -sS -o /dev/null -w '%{http_code}' "$@" || true; }

# A freshly deployed Worker (and each secret put) reaches Cloudflare unevenly for a while.
# Wait (SMOKE_WAIT_S, default 120) for 4 consecutive clean probes.
streak=0
for _ in $(seq 1 $(( ${SMOKE_WAIT_S:-120} / 3 ))); do
  if [[ "$(curl -sS --max-time 5 "$EDGE/healthz" 2>/dev/null || true)" == "ok" \
     && "$(status --max-time 5 -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' "$EDGE/api/config")" == "403" ]]; then
    streak=$((streak + 1)); [[ "$streak" -ge 4 ]] && break
  else streak=0; fi
  sleep 3
done
body="$(curl -sS "$EDGE/healthz" || true)"
[[ "$(status "$EDGE/healthz")" == "200" && "$body" == "ok" ]] && ok "/healthz from the edge" || fail "/healthz did not return the edge body (got: ${body:0:60})"

info_body="$(curl -sS "$EDGE/session/info" || true)"
got_mode="$(python3 -I -c 'import json,sys; print(json.loads(sys.argv[1]).get("mode",""))' "$info_body" 2>/dev/null || true)"
if [[ -n "$MODE" ]]; then
  [[ "$got_mode" == "$MODE" ]] && ok "/session/info mode $got_mode" || fail "/session/info mode ${got_mode:-<none>} (want $MODE: re-run set-edge-secrets.sh)"
else
  [[ -n "$got_mode" ]] && ok "/session/info mode $got_mode" || fail "/session/info returned no mode"
fi

hdr="$(curl -sS -o /dev/null -D - "$EDGE/embed/" | tr -d '\r' || true)"
csp="$(grep -i '^content-security-policy:' <<<"$hdr" || true)"
code="$(status "$EDGE/embed/")"
[[ "$code" == 200 ]] && ok "/embed/ is served" || fail "/embed/ got $code (SPA not assembled into the edge assets?)"
if [[ -n "$INST" ]]; then
  [[ "$csp" == *"frame-ancestors"*"$INST"* ]] && ok "/embed/ frame-ancestors allows $INST" || fail "/embed/ frame-ancestors does not list $INST (ALLOWED_ORIGIN)"
fi
[[ "$csp" == *localhost* ]] && fail "/embed/ CSP allows localhost" || ok "/embed/ CSP has no localhost"
csp_api="$(curl -sSI "$EDGE/session/info" | tr -d '\r' | grep -i '^content-security-policy:' || true)"
[[ "$csp_api" == *"frame-ancestors 'none'"* ]] && ok "non-embed paths are frame-ancestors 'none'" || fail "/session/info CSP is not frame-ancestors 'none'"
grep -qi '^strict-transport-security:' <<<"$hdr" && ok "HSTS present" || fail "HSTS missing"

code="$(status "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "unauthenticated /api/agents $code" || fail "unauthenticated /api/agents $code"
code="$(status -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' "$EDGE/api/config")"
[[ "$code" == "403" ]] && ok "cross-origin /api/config refused $code" || fail "cross-origin /api/config got $code (want 403)"
code="$(status -X POST -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' -H 'Content-Type: application/json' \
  -d '{"parentOrigin":"https://evil.example"}' "$EDGE/session/service")"
[[ "$code" == "403" || "$code" == "409" ]] && ok "cross-origin /session/service refused $code" || fail "cross-origin /session/service got $code (want 403/409)"
code="$(status -X POST -H "Origin: $EDGE" -H 'Sec-Fetch-Site: same-origin' -H 'Content-Type: application/json' \
  -d '{"token":"not.a.jwt","parentOrigin":"https://evil.example"}' "$EDGE/session/jwt")"
[[ "$code" == "403" || "$code" == "409" ]] && ok "/session/jwt refuses an unlisted parent ($code)" || fail "/session/jwt unlisted parent got $code (want 403/409)"
code="$(status "$EDGE/api/token")"; [[ "$code" == "404" ]] && ok "/api/token is 404" || fail "/api/token got $code (want 404)"
code="$(status "$EDGE/api/%2e%2e/api/token")"; [[ "$code" == "404" || "$code" == "400" ]] && ok "encoded traversal to /api/token blocked ($code)" || fail "encoded /api/token traversal got $code"
code="$(status -X POST -H 'Content-Length: 99999999' -H "Origin: $EDGE" -H 'Sec-Fetch-Site: same-origin' "$EDGE/api/agent/run")"
[[ "$code" == "413" || "$code" == "400" || "$code" == "401" || "$code" == "403" ]] && ok "oversize body rejected ($code)" || fail "oversize body got $code"
code="$(status -H 'Authorization: Bearer junk.token.value' "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "junk Bearer $code" || fail "junk Bearer got $code (want 401/403)"
code="$(status "$EDGE/sdk.js")"; [[ "$code" == "404" ]] && ok "no file outside /embed/ is served" || fail "/sdk.js got $code (want 404)"

if [[ -n "${CONN:-}" || -n "${SERVICE:-}" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN}"
  st="$(snow sql ${CONN:+-c "$CONN"} --enable-templating none -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  grep -q READY <<<"$st" && ok "service $svc READY" || fail "service $svc not READY"
fi

if [[ -n "$INST" && -f "$ENV_FILE" && -n "$(envval SERVICENOW_OAUTH_CLIENT_ID)" && -n "$(envval SERVICENOW_SCOPE)" ]]; then
  # In a subshell: sn.sh's die must only fail this probe.
  if out="$( (source "$ROOT/apps/servicenow/scripts/lib/sn.sh"; sn_init; trap sn_cleanup EXIT
      SN_ALLOW_FAIL=1 sn_get "/api/$(envval SERVICENOW_SCOPE)/agents/config" >/dev/null; sn_status) 2>&1)"; then
    [[ "${out##*$'\n'}" == 200 ]] && ok "instance /api/$(envval SERVICENOW_SCOPE)/agents/config 200" \
      || fail "instance agents/config answered ${out##*$'\n'} (app not installed, or the OAuth user lacks the role)"
  else
    fail "instance check: ${out##*$'\n'}"
  fi
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
