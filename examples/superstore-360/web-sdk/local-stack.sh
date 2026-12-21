#!/usr/bin/env bash
# Local stack for the web-sdk examples: the web-sdk server on 127.0.0.1:3000 and the Node edge on
# http://localhost:8080, both on loopback, with throwaway session secrets.
#   local-stack.sh service    server local-pat (SNOWFLAKE_PAT) + edge pat: one shared identity, no sign-in
#   local-stack.sh jwt        server + edge embedder-jwt: per-user tokens from dev-minter.mjs (dev-keygen.sh first)
# Reads only apps/web-sdk/.env (SNOWFLAKE_ACCOUNT, DEFAULT_AGENT_FQN, SNOWFLAKE_PAT or WEB_SDK_JWT_*).
# Embedding pages may be any http://localhost port (WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1). Never deploy this.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/env.sh"

MODE="${1:-}"
[[ "$MODE" == service || "$MODE" == jwt ]] || { sed -n '2,7p' "$0"; exit 2; }
[[ -f "$ENV_FILE" ]] || die "${ENV_FILE#$ROOT/} not found (copy apps/web-sdk/.env.example)"
command -v openssl >/dev/null || die "openssl not found on PATH"

ACCOUNT="$(envval SNOWFLAKE_ACCOUNT)"; AGENT="$(envval DEFAULT_AGENT_FQN)"
[[ -n "$ACCOUNT" ]] || die "set SNOWFLAKE_ACCOUNT in ${ENV_FILE#$ROOT/}"
[[ -n "$AGENT" ]] || die "set DEFAULT_AGENT_FQN in ${ENV_FILE#$ROOT/} (SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT)"
CEILING="${WEB_SDK_ACTION_CEILING:-setFilter,custom:open-order}"

if [[ "$MODE" == service ]]; then
  PAT="$(envval SNOWFLAKE_PAT)"
  [[ -n "$PAT" ]] || die "service mode needs SNOWFLAKE_PAT in ${ENV_FILE#$ROOT/} (a PAT for a dedicated test user)"
  SERVER_ENV=(WEB_SDK_AUTH_MODE=local-pat SNOWFLAKE_PAT="$PAT")
  EDGE_ENV=(WEB_SDK_AUTH_MODE=pat)
else
  ISS="$(envval WEB_SDK_JWT_ISSUER)"; AUD="$(envval WEB_SDK_JWT_AUDIENCE)"; KEY="$(envval WEB_SDK_JWT_PUBLIC_KEY)"
  [[ -n "$ISS" && -n "$AUD" ]] || die "set WEB_SDK_JWT_ISSUER and WEB_SDK_JWT_AUDIENCE in ${ENV_FILE#$ROOT/}"
  [[ -n "$KEY" ]] || die "WEB_SDK_JWT_PUBLIC_KEY is empty; run apps/web-sdk/scripts/dev-keygen.sh"
  SERVER_ENV=(WEB_SDK_AUTH_MODE=embedder-jwt)
  EDGE_ENV=(WEB_SDK_AUTH_MODE=embedder-jwt WEB_SDK_JWT_ISSUER="$ISS" WEB_SDK_JWT_AUDIENCE="$AUD" WEB_SDK_JWT_PUBLIC_KEY="$KEY")
fi

if [[ ! -f "$ROOT/packages/web-sdk-edge/dist/embed/index.html" || ! -f "$ROOT/packages/web-sdk-edge/dist/sdk.js" ]]; then
  step "Building the SDK, the embed SPA and the edge assets"
  (cd "$ROOT" && npm run build -w packages/web-sdk-client && npm run build -w packages/web-sdk && npm run assemble -w packages/web-sdk-edge) >/dev/null
fi

# Fresh per run, never written to disk.
SHARED="$(openssl rand -hex 24)"; EDGE_SECRET="$(openssl rand -hex 32)"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

step "Server on 127.0.0.1:3000 ($MODE)"
(cd "$ROOT" && env -i PATH="$PATH" HOME="$HOME" HOST=127.0.0.1 PORT=3000 SNOWFLAKE_ACCOUNT="$ACCOUNT" \
  DEFAULT_AGENT_FQN="$AGENT" WEB_SDK_ACTION_CEILING="$CEILING" WEB_SDK_SHARED_SECRET="$SHARED" \
  ALLOWED_ORIGIN=https://localhost "${SERVER_ENV[@]}" npx tsx packages/web-sdk-server/src/index.ts) &
pids+=($!)

step "Edge on http://localhost:8080"
(cd "$ROOT" && env -i PATH="$PATH" HOME="$HOME" HOST=127.0.0.1 PORT=8080 PUBLIC_ORIGIN=http://localhost:8080 \
  SPCS_BASE=http://127.0.0.1:3000 SPCS_PAT=local-stack-unused EDGE_SESSION_SECRET="$EDGE_SECRET" \
  WEB_SDK_SHARED_SECRET="$SHARED" WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1 "${EDGE_ENV[@]}" \
  npx tsx packages/web-sdk-edge/src/node/server.ts) &
pids+=($!)

for _ in $(seq 1 40); do
  curl -fsS -o /dev/null http://localhost:8080/healthz 2>/dev/null && curl -fsS -o /dev/null http://127.0.0.1:3000/healthz 2>/dev/null && break
  sleep 0.5
done
curl -fsS -o /dev/null http://localhost:8080/healthz || die "the edge did not start"
info "Ready. Edge: http://localhost:8080 (sdk: /sdk.js). Action ceiling: $CEILING. Ctrl-C stops both."
wait
