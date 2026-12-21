#!/usr/bin/env bash
# Read-only post-deploy check: edge /healthz, unsigned Slack webhook, unauthenticated /api, /api/token, and
# (with CONN, SERVICE or SNOWFLAKE_CONNECTION set and snow on PATH) service READY.
#   bash apps/slack/scripts/smoke-test.sh [https://edge.example]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
EDGE="${1:-${EDGE_PUBLIC_URL:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval EDGE_PUBLIC_URL)"
[[ -n "$EDGE" ]] || { echo "usage: $0 https://edge.example (or set EDGE_PUBLIC_URL in apps/slack/.env)" >&2; exit 1; }
EDGE="${EDGE%/}"
FAILS=0
ok()   { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
status() { curl -sS -o /dev/null -w '%{http_code}' "$@" || true; }
unsigned_event() { status --max-time 5 -X POST -H 'Content-Type: application/json' --data '{"type":"url_verification","challenge":"x"}' "$EDGE/api/slack/events"; }

# A freshly deployed Worker (and each secret put) reaches Cloudflare unevenly for a while.
# Wait (SMOKE_WAIT_S, default 120) for 4 consecutive clean probes.
streak=0
for _ in $(seq 1 $(( ${SMOKE_WAIT_S:-120} / 3 ))); do
  if [[ "$(curl -sS --max-time 5 "$EDGE/healthz" 2>/dev/null || true)" == "ok" && "$(unsigned_event)" == "401" ]]; then
    streak=$((streak + 1)); [[ "$streak" -ge 4 ]] && break
  else streak=0; fi
  sleep 3
done

body="$(curl -sS "$EDGE/healthz" || true)"
code="$(status "$EDGE/healthz")"
if [[ "$code" == 200 && "$body" == ok ]]; then ok "/healthz 200 from the Worker"; else fail "/healthz $code (body: ${body:0:60})"; fi
code="$(unsigned_event)"
if [[ "$code" == 401 ]]; then ok "unsigned POST /api/slack/events 401"; else fail "unsigned POST /api/slack/events $code (want 401)"; fi
code="$(status "$EDGE/api/agents")"
if [[ "$code" == 403 ]]; then ok "/api/agents without an Origin 403"; else fail "/api/agents without an Origin $code (want 403)"; fi
code="$(status -H "Origin: $EDGE" "$EDGE/api/agents")"
if [[ "$code" == 401 ]]; then ok "/api/agents without a session 401"; else fail "/api/agents without a session $code (want 401)"; fi
code="$(status "$EDGE/api/token")"
if [[ "$code" == 404 ]]; then ok "/api/token 404"; else fail "/api/token $code (want 404)"; fi

if [[ -n "${CONN:-}" || -n "${SERVICE:-}" || -n "$(snow_conn 2>/dev/null || true)" ]] && command -v snow >/dev/null; then
  svc="${SERVICE:-AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK}"
  st="$(snow_sql -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$svc')" 2>/dev/null || true)"
  if grep -q READY <<<"$st"; then ok "service $svc READY"; else fail "service $svc not READY"; fi
fi
[[ "$FAILS" == 0 ]] || { echo "$FAILS failed"; exit 1; }
echo "ok"
