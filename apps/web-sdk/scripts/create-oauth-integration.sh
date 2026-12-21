#!/usr/bin/env bash
# embedder-jwt only: create AGENTS_WEBSDK_EXTOAUTH from apps/web-sdk/.env (WEB_SDK_JWT_ISSUER, WEB_SDK_JWT_AUDIENCE and the PEM
# in WEB_SDK_JWT_PUBLIC_KEY, which dev-keygen.sh fills for a dev key). Dry run (prints the SQL; public key only) unless --apply.
# CREATE ... IF NOT EXISTS never changes an existing integration; --update instead ALTERs its issuer, audience and key.
# A JWKS-only install (WEB_SDK_JWT_JWKS_URL) gets EXTERNAL_OAUTH_JWS_KEYS_URL instead of a pinned key.
#   bash apps/web-sdk/scripts/create-oauth-integration.sh [-c <conn>] [--update] [--apply]
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/scripts/lib/guard.sh"
INT=AGENTS_WEBSDK_EXTOAUTH
CONN=""; APPLY=0; UPDATE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --update) UPDATE=1; shift ;;
    --apply) APPLY=1; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/web-sdk/.env.example)"
mode="$(envval WEB_SDK_AUTH_MODE)"
[[ "$mode" == embedder-jwt ]] || warn "WEB_SDK_AUTH_MODE=${mode:-unset}; ${INT} is only used by embedder-jwt (oidc: see install § 4 step 7)"

ISS="$(envval WEB_SDK_JWT_ISSUER)"; AUD="$(envval WEB_SDK_JWT_AUDIENCE)"; JWKS="$(envval WEB_SDK_JWT_JWKS_URL)"
[[ -n "$ISS" && -n "$AUD" ]] || die "set WEB_SDK_JWT_ISSUER and WEB_SDK_JWT_AUDIENCE in ${ENV_FILE#"$ROOT"/} first"
[[ "$ISS$AUD$JWKS" != *"'"* && "$ISS$AUD$JWKS" != *\\* ]] || die "issuer, audience and JWKS URL must not contain a quote or backslash"
KEY=""
if [[ -n "$(envval WEB_SDK_JWT_PUBLIC_KEY)" ]]; then
  # .env keeps the PEM on one line with literal \n; keep only the base64 body.
  KEY="$(envval WEB_SDK_JWT_PUBLIC_KEY | awk '{ gsub(/\\n/, "\n"); print }' | grep -v -- '-----' | tr -d '\n[:space:]')"
  [[ "$KEY" =~ ^[A-Za-z0-9+/=]+$ ]] && (( ${#KEY} >= 300 )) || die "WEB_SDK_JWT_PUBLIC_KEY is not a PEM RSA public key (run dev-keygen.sh, or paste your backend's public key)"
elif [[ -n "$JWKS" ]]; then
  [[ "$JWKS" =~ ^https:// ]] || die "WEB_SDK_JWT_JWKS_URL must be https"
else
  die "set WEB_SDK_JWT_PUBLIC_KEY (PEM) or WEB_SDK_JWT_JWKS_URL"
fi
if [[ -n "$KEY" ]]; then keyline="EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '${KEY}'"; else keyline="EXTERNAL_OAUTH_JWS_KEYS_URL = '${JWKS}'"; fi

if (( UPDATE )); then
  SQL="USE ROLE ACCOUNTADMIN;
ALTER SECURITY INTEGRATION ${INT} SET
  EXTERNAL_OAUTH_ISSUER = '${ISS}'
  EXTERNAL_OAUTH_AUDIENCE_LIST = ('${AUD}')
  ${keyline};"
else
  SQL="USE ROLE ACCOUNTADMIN;
CREATE SECURITY INTEGRATION IF NOT EXISTS ${INT}
  TYPE = EXTERNAL_OAUTH
  ENABLED = TRUE
  EXTERNAL_OAUTH_TYPE = CUSTOM
  EXTERNAL_OAUTH_ISSUER = '${ISS}'
  ${keyline}
  EXTERNAL_OAUTH_AUDIENCE_LIST = ('${AUD}')
  EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
  EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
  EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
  EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE'
  EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN', 'ORGADMIN', 'SECURITYADMIN');"
fi

if (( APPLY == 0 )); then
  step "Dry run. SQL that --apply would run:"
  printf '%s\n' "$SQL" | sed 's/^/  /'
  exit 0
fi
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
exists=0
snow_sql --format json -q "SHOW SECURITY INTEGRATIONS LIKE '${INT}'" 2>/dev/null | grep -qi -- "\"${INT}\"" && exists=1
if (( UPDATE )); then
  (( exists )) || die "${INT} does not exist; create it first (drop --update)"
  step "Updating ${INT} (issuer ${ISS})"
else
  (( exists == 0 )) || { info "${INT} already exists; left unchanged (pass --update to change its issuer, audience or key)"; exit 0; }
  step "Creating ${INT} (issuer ${ISS})"
fi
F="$(mktemp "${TMPDIR:-/tmp}/websdk-oauth.XXXXXX")"; trap 'rm -f "$F"' EXIT
printf '%s\n' "$SQL" > "$F"
snow_sql --silent -f "$F" >/dev/null || die "the integration SQL failed"
info "done; the edge needs the same issuer, audience and key: set-edge-secrets.sh, then deploy-edge.sh"
echo "ok"
