#!/usr/bin/env bash
# external-oauth only: render create-oauth-integration.sql from apps/sap/.env (issuer, audience, role and the public
# half of SAP_OAUTH_PRIVATE_KEY) and create SAP_EDGE_OAUTH. Dry run (prints the SQL; public keys only) unless --apply.
# CREATE ... IF NOT EXISTS never changes an existing integration; --update instead ALTERs its keys, issuer, audience and
# role (EXTERNAL_OAUTH_RSA_PUBLIC_KEY = the current key, _2 = SAP_OAUTH_PREVIOUS_PRIVATE_KEY during a rotation).
#   bash apps/sap/scripts/create-oauth-integration.sh [-c <conn>] [--update] [--apply]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
SQL_TEMPLATE="$ROOT/apps/sap/scripts/create-oauth-integration.sql"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
# shellcheck source=sap.sh
source "$ROOT/apps/sap/scripts/sap.sh"
# shellcheck source=names.sh
source "$ROOT/apps/sap/scripts/names.sh"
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
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/sap/.env.example)"
command -v openssl >/dev/null || die "openssl not found on PATH"
mode="$(envval SAP_AUTH_MODE)"; mode="${mode:-external-oauth}"
[[ "$mode" == external-oauth ]] || warn "SAP_AUTH_MODE=$mode; $SAP_OAUTH_INT is only used by external-oauth"

ISS="$(oauth_issuer)"; AUD="$(oauth_audience)"; ROLE="$(oauth_role)"
[[ "$ISS" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SAP_OAUTH_ISSUER (or SAP_EDGE_URL) must be a bare https origin (got '${ISS}')"
[[ "$AUD" =~ ^https://[a-z0-9.-]+\.snowflakecomputing\.com$ ]] || die "SAP_OAUTH_AUDIENCE must be https://<org>-<account>.snowflakecomputing.com (got '${AUD}')"
[[ "$ROLE" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "SAP_OAUTH_ROLE \"$ROLE\" is not a plain identifier"
[[ -n "$(envval SAP_OAUTH_PRIVATE_KEY)" ]] || die "SAP_OAUTH_PRIVATE_KEY is empty; run set-edge-secrets.sh first (it generates the key)"
KEY="$(public_key_body SAP_OAUTH_PRIVATE_KEY)"
# A 2048-bit SPKI is 392 base64 characters; the bash ERE bound tops out at 255, so check the length separately.
[[ "$KEY" =~ ^[A-Za-z0-9+/=]+$ ]] && (( ${#KEY} >= 300 )) || die "could not derive the public key from SAP_OAUTH_PRIVATE_KEY (not a PKCS#8 RSA key?)"
KEY2=""
if [[ -n "$(envval SAP_OAUTH_PREVIOUS_PRIVATE_KEY)" ]]; then
  KEY2="$(public_key_body SAP_OAUTH_PREVIOUS_PRIVATE_KEY)"
  [[ "$KEY2" =~ ^[A-Za-z0-9+/=]+$ ]] && (( ${#KEY2} >= 300 )) || die "could not derive the public key from SAP_OAUTH_PREVIOUS_PRIVATE_KEY"
fi

SQL_FILE="$(mktemp "${TMPDIR:-/tmp}/sap-oauth.XXXXXX")"
trap 'rm -f "$SQL_FILE"' EXIT
if (( UPDATE )); then
  {
    echo "USE ROLE ACCOUNTADMIN;"
    echo "ALTER SECURITY INTEGRATION ${SAP_OAUTH_INT} SET"
    echo "  EXTERNAL_OAUTH_ISSUER = '${ISS}'"
    echo "  EXTERNAL_OAUTH_AUDIENCE_LIST = ('${AUD}')"
    echo "  EXTERNAL_OAUTH_ALLOWED_ROLES_LIST = ('${ROLE}')"
    [[ -z "$KEY2" ]] || echo "  EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2 = '${KEY2}'"
    echo "  EXTERNAL_OAUTH_RSA_PUBLIC_KEY = '${KEY}';"
    [[ -n "$KEY2" ]] || echo "ALTER SECURITY INTEGRATION ${SAP_OAUTH_INT} UNSET EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2;"
  } > "$SQL_FILE"
else
  sed -e "s#REPLACE_WITH_ISSUER#${ISS}#g" -e "s#REPLACE_WITH_PUBLIC_KEY#${KEY}#g" \
      -e "s#REPLACE_WITH_AUDIENCE#${AUD}#g" -e "s#REPLACE_WITH_ROLE#${ROLE}#g" "$SQL_TEMPLATE" > "$SQL_FILE"
  [[ -z "$KEY2" ]] || warn "SAP_OAUTH_PREVIOUS_PRIVATE_KEY is set; a new integration trusts only the current key (use --update during a rotation)"
fi
grep -q REPLACE_WITH_ "$SQL_FILE" && die "unrendered placeholder left in the SQL"

if (( APPLY == 0 )); then
  step "Dry run. SQL that --apply would run:"
  grep -vE '^[[:space:]]*(--|$)' "$SQL_FILE" | sed 's/^/  /'
  exit 0
fi
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
if (( UPDATE )); then
  snow_sql --format json -q "SHOW SECURITY INTEGRATIONS LIKE '${SAP_OAUTH_INT}'" | grep -qi -- "\"${SAP_OAUTH_INT}\"" \
    || die "${SAP_OAUTH_INT} does not exist; create it first (drop --update)"
  step "Updating ${SAP_OAUTH_INT} (issuer ${ISS})"
else
  step "Creating ${SAP_OAUTH_INT} (issuer ${ISS})"
fi
snow_sql -f "$SQL_FILE" >/dev/null || die "the integration SQL failed (re-run without --apply to review it)"
info "Grant ${ROLE} to every mapped user, and keep their network policies restricted (bootstrap-snowflake.sql)."
echo "ok"
