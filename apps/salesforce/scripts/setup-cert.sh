#!/usr/bin/env bash
# external-oauth: read the org's JWT signing certificate and write its public key to .env (SALESFORCE_JWT_PUBLIC_KEY).
#   setup-cert.sh [--print]
# Needs SF_ORG_ALIAS (and SF_LOGIN_URL for the login hint) in apps/salesforce/.env.
# The certificate (Setup > Certificate and Key Management > Create Self-Signed Certificate, API name
# SnowflakeAgentsCert, "Exportable Private Key" OFF) must exist: the Metadata API cannot create a key pair.
# The private key never leaves Salesforce; Apex signs with Crypto.signWithCertificate.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/apps/salesforce/scripts/lib/sf.sh"
PRINT=0
case "${1:-}" in
  --print) PRINT=1 ;;
  -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
  "") ;;
  *) die "unknown argument: $1" ;;
esac
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found"
CERT="${CERT_DEV_NAME:-SnowflakeAgentsCert}"
require_sf_cli; ALIAS="$SF_ORG_ALIAS"
command -v openssl >/dev/null || die "openssl not found on PATH"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
step "Retrieving certificate $CERT from $ALIAS"
mkdir -p "$TMP/force-app"
printf '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"67.0"}' > "$TMP/sfdx-project.json"
(cd "$TMP" && sf project retrieve start -o "$ALIAS" -m "Certificate:$CERT" >/dev/null 2>&1) \
  || die "certificate $CERT not found in $ALIAS. Create it in Setup > Certificate and Key Management (self-signed, API name $CERT, 2048-bit, exportable key OFF), then re-run."
CRT="$(find "$TMP" -name "$CERT.crt" | head -1)"
[[ -n "$CRT" ]] || die "retrieve returned no $CERT.crt"
PUB="$(openssl x509 -in "$CRT" -pubkey -noout)"
[[ "$PUB" == *"BEGIN PUBLIC KEY"* ]] || die "could not extract a public key"
FLAT="$(printf '%s' "$PUB" | awk '{printf "%s\\n", $0}')"   # single line with literal \n; the edge expands it
if [[ "$PRINT" == 1 ]]; then printf '%s\n' "$PUB"; exit 0; fi
if grep -qE '^[[:space:]]*SALESFORCE_JWT_PUBLIC_KEY[[:space:]]*=' "$ENV_FILE"; then
  python3 - "$ENV_FILE" "$FLAT" <<'PY'
import re, sys
p, v = sys.argv[1], sys.argv[2]
s = open(p).read()
s = re.sub(r'(?m)^(\s*SALESFORCE_JWT_PUBLIC_KEY\s*=).*$', lambda m: m.group(1) + '"' + v + '"', s, count=1)
open(p, 'w').write(s)
PY
else
  printf 'SALESFORCE_JWT_PUBLIC_KEY="%s"\n' "$FLAT" >> "$ENV_FILE"
fi
info "SALESFORCE_JWT_PUBLIC_KEY written to ${ENV_FILE#$ROOT/}. Run set-edge-secrets.sh, then create the Snowflake integration (bootstrap-snowflake.sql, with --print for the key)."
