#!/usr/bin/env bash
# Read-only post-deploy check of the edge. Usage: bash apps/powerbi/scripts/smoke-test.sh [https://edge.example]  (default: POWERBI_EDGE_URL from apps/powerbi/.env)
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/powerbi/.env}"
source "$ROOT/scripts/lib/env.sh"
EDGE="${POWERBI_EDGE_URL:-${1:-}}"
[[ -z "$EDGE" && -f "$ENV_FILE" ]] && EDGE="$(envval POWERBI_EDGE_URL)"
[[ -n "$EDGE" ]] || { echo "usage: POWERBI_EDGE_URL=https://edge.example $0" >&2; exit 1; }
EDGE="${EDGE%/}"
FAILS=0
ok() { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; FAILS=$((FAILS+1)); }
code() { curl -sS -o /dev/null -w '%{http_code}' "$@" || echo 000; }
c="$(code "$EDGE/healthz")"
[[ "$c" == "200" || "$c" == "404" ]] && ok "/healthz $c (200 on Node edge, 404 on Worker)" || fail "/healthz $c"
c="$(code "$EDGE/api/agents")"
[[ "$c" == "401" || "$c" == "403" ]] && ok "unauthenticated /api/agents $c" || fail "unauthenticated /api/agents $c"
c="$(code -X POST -H 'Content-Type: application/json' -d '{"entraToken":"x"}' "$EDGE/token/exchange")"
[[ "$c" == "401" || "$c" == "400" ]] && ok "bad-token /token/exchange $c" || fail "bad-token /token/exchange $c"
c="$(code "$EDGE/api/token")"
[[ "$c" == "404" ]] && ok "/api/token 404" || fail "/api/token $c"
cors="$(curl -sS -i -X OPTIONS -H 'Origin: null' -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: x-edge-session' "$EDGE/api/agents" 2>/dev/null | tr -d '\r' | grep -i '^access-control-allow-origin' || true)"
[[ -n "$cors" ]] && ok "opaque-origin CORS preflight ($cors)" || fail "no Access-Control-Allow-Origin on preflight for Origin: null"
[[ "$FAILS" == 0 ]] || exit 1
echo "ok"
