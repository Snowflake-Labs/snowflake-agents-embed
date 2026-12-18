#!/usr/bin/env bash
# embedder-jwt (dev only): write an RSA signing pair to apps/web-sdk/.keys/ and its public key to .env (WEB_SDK_JWT_PUBLIC_KEY).
#   dev-keygen.sh [--force] [--print]
# --force replaces an existing pair; --print writes nothing and prints the External OAuth SQL for the current key.
# The private key is the dev minter's (examples/superstore-360/web-sdk/dev-minter.mjs). It can assert any user and
# tenant: use it only with a dedicated test user, and use your own backend's key in production.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
KEYS="${WEB_SDK_KEYS_DIR:-$ROOT/apps/web-sdk/.keys}"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/env.sh"
FORCE=0; PRINT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --force) FORCE=1 ;;
    --print) PRINT=1 ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
command -v openssl >/dev/null || die "openssl not found on PATH"
PRIV="$KEYS/dev-embedder.pem"; PUBF="$KEYS/dev-embedder.pub.pem"

if [[ "$PRINT" == 1 ]]; then
  [[ -f "$PUBF" ]] || die "$PUBF not found; run dev-keygen.sh first"
  [[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found"
  ISS="$(envval WEB_SDK_JWT_ISSUER)"; AUD="$(envval WEB_SDK_JWT_AUDIENCE)"
  [[ -n "$ISS" && -n "$AUD" ]] || die "set WEB_SDK_JWT_ISSUER and WEB_SDK_JWT_AUDIENCE in ${ENV_FILE#$ROOT/} first"
  [[ "$ISS$AUD" != *"'"* ]] || die "issuer and audience must not contain a quote"
  BODY="$(grep -v -- '-----' "$PUBF" | tr -d '\n')"
  cat <<SQL
USE ROLE ACCOUNTADMIN;
CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_WEBSDK_EXTOAUTH
  TYPE = EXTERNAL_OAUTH
  ENABLED = TRUE
  EXTERNAL_OAUTH_TYPE = CUSTOM
  EXTERNAL_OAUTH_ISSUER = '$ISS'
  EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '$BODY'
  EXTERNAL_OAUTH_AUDIENCE_LIST = ('$AUD')
  EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
  EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
  EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
  EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE';
SQL
  exit 0
fi

[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found (copy apps/web-sdk/.env.example)"
if [[ -f "$PRIV" && "$FORCE" != 1 ]]; then
  die "$PRIV exists; pass --force to replace it (tokens signed with the old key stop verifying)"
fi
mkdir -p "$KEYS"; chmod 700 "$KEYS"
step "Generating a 2048-bit RSA pair in ${KEYS#$ROOT/}"
( umask 077; openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$PRIV.tmp" 2>/dev/null ) || die "openssl genpkey failed"
openssl pkey -in "$PRIV.tmp" -pubout -out "$PUBF.tmp" 2>/dev/null || die "openssl pkey -pubout failed"
mv "$PRIV.tmp" "$PRIV"; mv "$PUBF.tmp" "$PUBF"
FLAT="$(awk '{printf "%s\\n", $0}' "$PUBF")"   # single line with literal \n; the edge expands it
if grep -qE '^[[:space:]]*WEB_SDK_JWT_PUBLIC_KEY[[:space:]]*=' "$ENV_FILE"; then
  python3 - "$ENV_FILE" "$FLAT" <<'PY'
import re, sys
p, v = sys.argv[1], sys.argv[2]
s = open(p).read()
s = re.sub(r'(?m)^(\s*WEB_SDK_JWT_PUBLIC_KEY\s*=).*$', lambda m: m.group(1) + '"' + v + '"', s, count=1)
open(p, 'w').write(s)
PY
else
  printf 'WEB_SDK_JWT_PUBLIC_KEY="%s"\n' "$FLAT" >> "$ENV_FILE"
fi
info "WEB_SDK_JWT_PUBLIC_KEY written to ${ENV_FILE#$ROOT/}. Run set-edge-secrets.sh, then create the integration (dev-keygen.sh --print)."
