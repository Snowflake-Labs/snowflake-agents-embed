#!/usr/bin/env bash
# Read-only post-deploy check: edge /healthz, SPA, unauthenticated /api, CORS, hardening probes, service READY,
# and (with the Tableau/Snowflake env set) the workbook view, safe list, network policy and Entra v2/upn claim.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/tableau/.env}"
source "$ROOT/scripts/lib/env.sh"
# snow_sql: -c via CONN, else SNOWFLAKE_CONNECTION from the .env.
source "$ROOT/scripts/lib/snow.sh"
EDGE="${TABLEAU_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval TABLEAU_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: TABLEAU_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
ORIGIN="${ALLOWED_ORIGIN_PROBE:-}"
[[ -z "$ORIGIN" && -f "$ENV_FILE" ]] && ORIGIN="$(envval ALLOWED_ORIGIN | cut -d, -f1 | tr -d ' ')"
FAILS=0
ok()   { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
status() { curl -sS -o /dev/null -w '%{http_code}' "$@" || true; }

# A freshly deployed Worker (and each secret put) reaches Cloudflare unevenly for a while: healthz, the SPA and the
# API can disagree between requests. Wait (SMOKE_WAIT_S, default 120) for 4 consecutive clean probes.
streak=0
for _ in $(seq 1 $(( ${SMOKE_WAIT_S:-120} / 3 ))); do
  if [[ "$(curl -sS --max-time 5 "$EDGE/healthz" 2>/dev/null || true)" == "ok" \
     && "$(status --max-time 5 "$EDGE/")" == "200" \
     && "$(status --max-time 5 -H 'Origin: https://evil.example' "$EDGE/api/config")" == "403" ]]; then
    streak=$((streak + 1)); [[ "$streak" -ge 4 ]] && break
  else streak=0; fi
  sleep 3
done
body="$(curl -sS "$EDGE/healthz" || true)"
[[ "$(status "$EDGE/healthz")" == "200" && "$body" == "ok" ]] && ok "/healthz from the Worker" || fail "/healthz did not return the Worker body (got: ${body:0:60})"
code="$(status "$EDGE/")"; [[ "$code" == "200" ]] && ok "SPA / $code" || fail "SPA / $code"
code="$(status "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "unauthenticated /api/agents $code" || fail "unauthenticated /api/agents $code"
code="$(status -H 'Origin: https://evil.example' "$EDGE/api/config")"
[[ "$code" == "403" ]] && ok "foreign Origin rejected $code" || fail "foreign Origin got $code (want 403)"
if [[ -n "$ORIGIN" ]]; then
  hdr="$(curl -sS -o /dev/null -D - -H "Origin: $ORIGIN" "$EDGE/api/config" || true)"
  grep -qi "^access-control-allow-origin: $ORIGIN" <<<"$hdr" && ok "CORS allows $ORIGIN" || fail "CORS does not allow $ORIGIN"
fi
csp="$(curl -sSI "$EDGE/" | tr -d '\r' | grep -i '^content-security-policy:' || true)"
[[ "$csp" == *frame-ancestors* ]] && ok "CSP frame-ancestors present" || fail "CSP frame-ancestors missing"
[[ "$csp" == *localhost* ]] && fail "CSP allows localhost" || ok "CSP has no localhost"
# --- edge hardening (matches the Teams smoke test) ---
code="$(status "$EDGE/api/token")"; [[ "$code" == "404" ]] && ok "/api/token is 404" || fail "/api/token got $code (want 404)"
code="$(status "$EDGE/api/%2e%2e/api/token")"; [[ "$code" == "404" || "$code" == "400" ]] && ok "encoded traversal to /api/token blocked ($code)" || fail "encoded /api/token traversal got $code"
code="$(status -X POST -H 'Content-Length: 99999999' -H "Origin: ${ORIGIN:-https://x.example}" "$EDGE/api/agent/run")"
[[ "$code" == "413" || "$code" == "400" || "$code" == "401" || "$code" == "403" ]] && ok "oversize body rejected ($code)" || fail "oversize body got $code"
code="$(status -H 'Authorization: Bearer junk.token.value' "$EDGE/api/agents")"
[[ "$code" == "401" || "$code" == "403" ]] && ok "junk Bearer $code" || fail "junk Bearer got $code (want 401/403)"
# A cold SPCS endpoint can answer 503 for a few seconds; retry before judging.
for _ in 1 2 3 4 5; do code="$(status "$EDGE/oauth/start?ticket=bad")"; [[ "$code" != 503 ]] && break; sleep 3; done
case "$code" in 400) ok "/oauth/start?ticket=bad 400" ;; 404) ok "no OAuth broker on this edge (/oauth 404)" ;; *) fail "/oauth/start?ticket=bad got $code" ;; esac
hdr="$(curl -sSI "$EDGE/" | tr -d '\r')"
grep -qi '^strict-transport-security:' <<<"$hdr" && ok "HSTS present" || fail "HSTS missing"

# --- Tableau Cloud: edge is on the site extension safe list (read-only plan) ---
if [[ "${SMOKE_SKIP_SAFELIST:-0}" != 1 && -n "$(envval TABLEAU_PAT 2>/dev/null || true)" ]] && command -v python3 >/dev/null; then
  plan="$(python3 "$ROOT/apps/tableau/scripts/site-extensions.py" plan --edge "$EDGE" 2>&1 || true)"
  if grep -qiE 'already|present|ok' <<<"$plan" && ! grep -qiE 'would add|missing' <<<"$plan"; then ok "edge is on the site extension safe list"
  else fail "edge not on the site extension safe list (run site-extensions.py plan)"; fi
fi

# --- network policy on the service user (FAIL, not SKIP) ---
if [[ -n "${CONN:-}" || -n "${SERVICE:-}" ]] && command -v snow >/dev/null && [[ -n "${E2E_SERVICE_USER:-}" ]]; then
  np="$(snow_sql -q "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER $E2E_SERVICE_USER" 2>/dev/null || true)"
  grep -Eq 'USER' <<<"$np" && ok "user $E2E_SERVICE_USER has a user-level network policy" || fail "user $E2E_SERVICE_USER has no network policy"
fi

# --- external-oauth: Entra app must issue v2 tokens with the upn claim ---
if [[ "${TABLEAU_AUTH_MODE:-$(envval TABLEAU_AUTH_MODE 2>/dev/null || true)}" == "external-oauth" ]] && command -v az >/dev/null; then
  app="$(envval EXTERNAL_OAUTH_AUDIENCE 2>/dev/null | sed 's#^api://##; s#[,/].*##')"
  if [[ -n "$app" ]]; then
    j="$(az ad app show --id "$app" -o json 2>/dev/null || true)"
    [[ -z "$j" ]] && fail "cannot read Entra app $app (az login?)" || {
      grep -q '"requestedAccessTokenVersion": 2' <<<"$j" && ok "Entra app issues v2 tokens" || fail "Entra app requestedAccessTokenVersion is not 2"
      grep -q '"upn"' <<<"$j" && ok "Entra app has the upn optional claim" || fail "Entra app lacks the upn optional claim"
    }
  fi
fi

if [[ -n "${CONN:-}" || -n "${SERVICE:-}" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU}"
  st="$(snow_sql -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  grep -q READY <<<"$st" && ok "service $svc READY" || fail "service $svc not READY"
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
