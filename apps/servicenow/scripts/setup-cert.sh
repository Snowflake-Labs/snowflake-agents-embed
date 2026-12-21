#!/usr/bin/env bash
# external-oauth: create the JWT signing key on the instance and write its public key to .env.
#   setup-cert.sh [--rotate | --link | --print | --print-key]
#   --rotate     replace the keystore of an existing JWT provider (Snowflake must then trust the new key:
#                set EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 first, switch, then drop the old key)
#   --link       point <scope>.jwt_provider at the existing JWT provider "Snowflake Agents (<scope>)"; no new key
#                (use it when an app install left the property empty; deploy-sn.sh --create does it too)
#   --print      print the public key and the CREATE SECURITY INTEGRATION statement to paste; no instance call
#   --print-key  print only the public key body (one line, no PEM header or log lines) for EXTERNAL_OAUTH_RSA_PUBLIC_KEY
# Install the scoped app first (deploy-sn.sh --create). Generates an RSA 2048 key and self-signed certificate locally,
# wraps them in a Java keystore, uploads it to sys_certificate, and creates the JWT Keys (jwt_keystore_aliases) and JWT
# Provider (jwt_provider) records the scoped app signs with (sn_auth.GlideJWTAPI). Sets <scope>.jwt_provider when the app
# is installed. The private key exists locally only in a 0700 temp dir that is deleted on exit (only the uploaded
# keystore keeps it); the keystore password is stored only in .env (SERVICENOW_KEYSTORE_PASSWORD).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/env-write.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/apps/servicenow/scripts/lib/sn.sh"

ROTATE=0; PRINT=0; PRINT_KEY=0; LINK=0
for a in "$@"; do
  case "$a" in
    --rotate) ROTATE=1 ;;
    --print) PRINT=1 ;;
    --print-key) PRINT_KEY=1 ;;
    --link) LINK=1 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
(( ROTATE + PRINT + PRINT_KEY + LINK <= 1 )) || die "--rotate, --link, --print and --print-key are exclusive"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found"

# key_body — the SERVICENOW_JWT_PUBLIC_KEY body on one line, without the PEM armour. Dies if there is none.
key_body() {
  local pub body
  pub="$(envval SERVICENOW_JWT_PUBLIC_KEY)"
  [[ -n "$pub" ]] || die "SERVICENOW_JWT_PUBLIC_KEY is empty; run setup-cert.sh first"
  body="$(printf '%b\n' "$pub" | grep -v '^-----' | tr -d '\n')"
  [[ "$body" =~ ^[A-Za-z0-9+/]+=*$ ]] || die "SERVICENOW_JWT_PUBLIC_KEY in $ENV_FILE is not a PEM public key"
  printf '%s' "$body"
}

if (( PRINT_KEY )); then
  body="$(key_body)"
  printf '%s\n' "$body"
  exit 0
fi

if (( PRINT )); then
  body="$(key_body)"
  iss="$(envval SERVICENOW_JWT_ISSUER)"; iss="${iss:-$(envval SERVICENOW_INSTANCE_URL)}"; iss="${iss%/}"
  aud="$(envval SERVICENOW_JWT_AUDIENCE)"
  echo "Public key (EXTERNAL_OAUTH_RSA_PUBLIC_KEY):"
  echo "$body"
  echo
  echo "Run as ACCOUNTADMIN (see apps/servicenow/scripts/bootstrap-snowflake.sql):"
  cat <<SQL
CREATE SECURITY INTEGRATION IF NOT EXISTS AGENTS_SN_EXTOAUTH
  TYPE = EXTERNAL_OAUTH
  ENABLED = TRUE
  EXTERNAL_OAUTH_TYPE = CUSTOM
  EXTERNAL_OAUTH_ISSUER = '${iss:-<https://yourinstance.service-now.com>}'
  EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '$body'
  EXTERNAL_OAUTH_AUDIENCE_LIST = ('${aud:-https://<account>.snowflakecomputing.com}')
  EXTERNAL_OAUTH_TOKEN_USER_MAPPING_CLAIM = 'sub'
  EXTERNAL_OAUTH_SNOWFLAKE_USER_MAPPING_ATTRIBUTE = 'LOGIN_NAME'
  EXTERNAL_OAUTH_SCOPE_MAPPING_ATTRIBUTE = 'scp'
  EXTERNAL_OAUTH_BLOCKED_ROLES_LIST = ('ACCOUNTADMIN','ORGADMIN','SECURITYADMIN')
  EXTERNAL_OAUTH_ANY_ROLE_MODE = 'DISABLE';
-- After setup-cert.sh --rotate: ALTER SECURITY INTEGRATION AGENTS_SN_EXTOAUTH SET EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 = '$body';
SQL
  exit 0
fi

SCOPE="$(envval SERVICENOW_SCOPE)"
[[ "$SCOPE" =~ ^x_[a-z0-9_]+$ ]] || die "SERVICENOW_SCOPE is unset or invalid in $ENV_FILE"
NAME="$(sn_jwt_provider_name "$SCOPE")"

if (( LINK )); then
  sn_init; trap sn_cleanup EXIT
  step "Linking $SCOPE.jwt_provider to the existing JWT provider \"$NAME\""
  [[ -n "$(sn_find sys_properties "name=$SCOPE.jwt_provider")" ]] \
    || die "$SCOPE.jwt_provider does not exist on $SN_BASE: install the scoped app first (deploy-sn.sh --create)"
  cur="$(sn_find sys_properties "name=$SCOPE.jwt_provider" value)"
  sn_link_jwt_provider "$SCOPE" \
    || die "no JWT provider \"$NAME\" on $SN_BASE: run setup-cert.sh without --link to create the key and provider"
  if [[ "$cur" == "$SN_JWT_PROVIDER" ]]; then
    info "$SCOPE.jwt_provider already points at $SN_JWT_PROVIDER"
  else
    info "provider $SN_JWT_PROVIDER -> $SCOPE.jwt_provider (no new key; Snowflake keeps trusting the current one)"
  fi
  exit 0
fi

command -v openssl >/dev/null || die "openssl not found on PATH"
command -v keytool >/dev/null || die "keytool (a JDK) not found on PATH"
ALIAS=snowflake-agents
KS_TYPE="${SERVICENOW_KEYSTORE_TYPE:-jks}"
# sys_certificate.type for the keystore: the JWT Keys validator accepts only Java Key Store or BCFKS.
CERT_TYPE=key_store

sn_init
TMP="$(mktemp -d)"; chmod 700 "$TMP"; trap 'rm -rf "$TMP"; sn_cleanup' EXIT

step "Checking $SN_BASE for an existing JWT provider"
PROVIDER="$(sn_find jwt_provider "name=$NAME")"
KEYS_ID="$(sn_find jwt_keystore_aliases "name=$NAME")"
OLD_CERT="$(sn_find sys_certificate "name=$NAME")"
if [[ -n "$PROVIDER$KEYS_ID$OLD_CERT" && "$ROTATE" == 0 ]]; then
  die "\"$NAME\" already exists (provider ${PROVIDER:-none}, keys ${KEYS_ID:-none}, certificate ${OLD_CERT:-none}).
   Pass --link to point $SCOPE.jwt_provider at it, or --rotate to replace its key."
fi

step "Generating an RSA 2048 key and keystore"
PW="$(openssl rand -hex 24)"
( umask 077; printf '%s' "$PW" > "$TMP/pw" )
openssl req -x509 -newkey rsa:2048 -nodes -days 730 -subj "/CN=snowflake-agents-$SCOPE" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" >/dev/null 2>&1 || die "openssl could not create the key"
openssl pkcs12 -export -in "$TMP/cert.pem" -inkey "$TMP/key.pem" -name "$ALIAS" -out "$TMP/ks.p12" -passout "file:$TMP/pw" \
  || die "openssl could not create the PKCS12 keystore"
if [[ "$KS_TYPE" == jks ]]; then
  keytool -importkeystore -noprompt -srckeystore "$TMP/ks.p12" -srcstoretype PKCS12 -srcstorepass:file "$TMP/pw" \
    -destkeystore "$TMP/ks.jks" -deststoretype JKS -deststorepass:file "$TMP/pw" -destkeypass:file "$TMP/pw" >/dev/null 2>&1 \
    || die "keytool could not convert the keystore to JKS"
  KS_FILE="$TMP/ks.jks"
else
  KS_FILE="$TMP/ks.p12"
fi
PUB="$(openssl x509 -in "$TMP/cert.pem" -pubkey -noout)"
[[ "$PUB" == *"BEGIN PUBLIC KEY"* ]] || die "could not extract the public key"

step "Uploading the keystore to sys_certificate"
CERT_ID="$(sn_post /api/now/table/sys_certificate "$(sn_json name "$NAME" type "$CERT_TYPE" key_store_password "$PW" short_description "Snowflake Agents JWT signing key ($SCOPE)")" | sn_field sys_id)"
[[ -n "$CERT_ID" ]] || die "could not create the sys_certificate record"
code="$(curl -sS -m 60 -K "$SN_TMP/auth.cfg" -X POST -H 'Accept: application/json' -H 'Content-Type: application/octet-stream' \
  --data-binary "@$KS_FILE" -o /dev/null -w '%{http_code}' \
  "$SN_BASE/api/now/attachment/file?table_name=sys_certificate&table_sys_id=$CERT_ID&file_name=snowflake-agents.$KS_TYPE" || echo 000)"
[[ "$code" == 201 || "$code" == 200 ]] || die "keystore upload failed (HTTP $code)"
info "certificate $CERT_ID"

step "JWT Keys and JWT Provider"
KEYS_BODY="$(sn_json name "$NAME" key_source sys_certificate signing_keystore "$CERT_ID" signing_key_password "$PW" signing_algorithm rsa_256 active true)"
if [[ -n "$KEYS_ID" ]]; then
  sn_patch "/api/now/table/jwt_keystore_aliases/$KEYS_ID" "$KEYS_BODY" >/dev/null
else
  KEYS_ID="$(sn_post /api/now/table/jwt_keystore_aliases "$KEYS_BODY" | sn_field sys_id)"
fi
[[ -n "$KEYS_ID" ]] || die "could not create the jwt_keystore_aliases record"
[[ "$(sn_get "/api/now/table/jwt_keystore_aliases/$KEYS_ID?sysparm_fields=signing_keystore" | sn_field signing_keystore)" == "$CERT_ID" ]] \
  || die "jwt_keystore_aliases.signing_keystore did not take; check the field names on this release (System OAuth > JWT Keys)"
if [[ -z "$PROVIDER" ]]; then
  PROVIDER="$(sn_post /api/now/table/jwt_provider "$(sn_json name "$NAME" jwt_keystore_alias "$KEYS_ID" expiry_interval 300)" | sn_field sys_id)"
  [[ -n "$PROVIDER" ]] || die "could not create the jwt_provider record"
fi
[[ "$(sn_get "/api/now/table/jwt_provider/$PROVIDER?sysparm_fields=jwt_keystore_alias" | sn_field jwt_keystore_alias)" == "$KEYS_ID" ]] \
  || die "jwt_provider.jwt_keystore_alias did not take; check the field names on this release (System OAuth > JWT Providers)"
# The property is the app's record: writing it before the app exists would leave a stray global property that the
# install then resets, so only an installed app is linked here (deploy-sn.sh --create links it otherwise).
if [[ -n "$(sn_find sys_properties "name=$SCOPE.jwt_provider")" ]]; then
  sn_set_property "$SCOPE.jwt_provider" "$PROVIDER"
  info "provider $PROVIDER -> $SCOPE.jwt_provider"
else
  warn "$SCOPE is not installed yet: deploy-sn.sh --create links provider $PROVIDER to $SCOPE.jwt_provider"
fi
if [[ -n "$OLD_CERT" && "$OLD_CERT" != "$CERT_ID" ]]; then
  SN_ALLOW_FAIL=1 sn_delete "/api/now/table/sys_certificate/$OLD_CERT" >/dev/null
  info "removed the old certificate $OLD_CERT"
fi

# Quoted like before: the key holds literal \n sequences, which the edge expands.
FLAT="$(printf '%s' "$PUB" | awk '{printf "%s\\n", $0}')"
ENV_SET_VAL="\"$FLAT\"" env_set "$ENV_FILE" SERVICENOW_JWT_PUBLIC_KEY || die "could not write SERVICENOW_JWT_PUBLIC_KEY to $ENV_FILE"
ENV_SET_VAL="\"$PW\"" env_set "$ENV_FILE" SERVICENOW_KEYSTORE_PASSWORD || die "could not write SERVICENOW_KEYSTORE_PASSWORD to $ENV_FILE"
PW=""
info "SERVICENOW_JWT_PUBLIC_KEY and SERVICENOW_KEYSTORE_PASSWORD written to ${ENV_FILE#"$ROOT"/}"
info "Next: set-edge-secrets.sh, then the Snowflake integration (setup-cert.sh --print, or --print-key for the key alone)."
(( ROTATE )) && warn "rotated: Snowflake still trusts the old key until EXTERNAL_OAUTH_RSA_PUBLIC_KEY(_2) is updated"
exit 0
