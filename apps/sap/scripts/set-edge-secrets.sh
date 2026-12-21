#!/usr/bin/env bash
# Push edge secrets from apps/sap/.env to the Worker. Generates EDGE_SESSION_SECRET and SAP_SHARED_SECRET when
# absent and, in external-oauth mode, the edge's RSA-2048 issuer key (SAP_OAUTH_PRIVATE_KEY, SAP_OAUTH_KEY_ID),
# saving them only to apps/sap/.env and the Worker. Dies if the Worker is missing unless --create. Never echoes a secret.
#   set-edge-secrets.sh [--create] [--public|--hybrid|--privatelink]   (the flag overrides NETWORK_MODE)
#   set-edge-secrets.sh --generate-only         generate the missing secrets and key into .env; no Worker needed, push nothing
#   set-edge-secrets.sh --print-public-key      print the issuer public key(s) for the Snowflake integration; push nothing
#   set-edge-secrets.sh --rotate-key            move the key to SAP_OAUTH_PREVIOUS_*, generate a new one; push nothing
#   set-edge-secrets.sh --drop-previous-key     clear SAP_OAUTH_PREVIOUS_* in .env once Snowflake no longer needs it
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "$ROOT/scripts/lib/env-write.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
# shellcheck source=sap.sh
source "$ROOT/apps/sap/scripts/sap.sh"
EDGE_DIR="$ROOT/packages/sap-edge"
CREATE=0; ACTION=push; ENVFLAG=()
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/sap/.env.example)"
net="$(envval NETWORK_MODE)"; net="${net:-public}"
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --public|--hybrid|--privatelink) net="${a#--}" ;;
    --print-public-key) ACTION=print ;;
    --rotate-key) ACTION=rotate ;;
    --drop-previous-key) ACTION=drop ;;
    --generate-only) ACTION=generate ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
case "$net" in public|hybrid|privatelink) ;; *) die "NETWORK_MODE=$net (expected public|hybrid|privatelink)" ;; esac
# deploy-edge.sh deploys hybrid and privatelink under the privatelink wrangler env; secrets must follow it.
[[ "$net" == public ]] || ENVFLAG=(--env privatelink)
mode="$(envval SAP_AUTH_MODE)"; mode="${mode:-external-oauth}"
command -v openssl >/dev/null || die "openssl not found on PATH"

# gen_key: an RSA-2048 PKCS#8 PEM on one line (literal \n), in a variable only; it never touches disk unencrypted.
gen_key() { openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null | awk '{ printf "%s\\n", $0 }'; }
gen_kid() { printf 'sap-%s-%s' "$(date -u +%Y%m%d)" "$(openssl rand -hex 3)"; }
save() { ENV_SET_VAL="$2" env_set "$ENV_FILE" "$1" || die "could not write $1 to $ENV_FILE"; }
print_public() {
  local label="$1" key="$2" pem
  pem="$(public_pem "$key")"
  [[ -n "$pem" ]] || die "$key in $ENV_FILE is not a readable PKCS#8 private key"
  echo "  $label ($(envval "${key%_PRIVATE_KEY}_KEY_ID")):"
  printf '%s\n' "$pem" | sed 's/^/    /'
}
new_key() {
  local kid pem
  kid="$(gen_kid)"; pem="$(gen_key)"
  [[ "$pem" == *"BEGIN PRIVATE KEY"* ]] || die "openssl genpkey did not produce a PKCS#8 key"
  save SAP_OAUTH_KEY_ID "$kid"
  save SAP_OAUTH_PRIVATE_KEY "$pem"
  unset pem
  echo "  generated issuer key $kid and saved it to $ENV_FILE"
}
next_steps_integration() {
  info "Snowflake must trust the public key before the edge signs with it: create or update the External OAuth integration"
  info "  (docs/sap/sap-install.md, EXTERNAL_OAUTH_RSA_PUBLIC_KEY$1; JWKS at <SAP_EDGE_URL>/.well-known/jwks.json)"
}

case "$ACTION" in
  print)
    [[ -n "$(envval SAP_OAUTH_PRIVATE_KEY)" ]] || die "SAP_OAUTH_PRIVATE_KEY is empty; run set-edge-secrets.sh (external-oauth) first"
    step "Issuer public key(s) for SAP_EDGE_OAUTH"
    print_public "EXTERNAL_OAUTH_RSA_PUBLIC_KEY" SAP_OAUTH_PRIVATE_KEY
    [[ -z "$(envval SAP_OAUTH_PREVIOUS_PRIVATE_KEY)" ]] || print_public "EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2" SAP_OAUTH_PREVIOUS_PRIVATE_KEY
    exit 0 ;;
  rotate)
    [[ -n "$(envval SAP_OAUTH_PRIVATE_KEY)" ]] || die "SAP_OAUTH_PRIVATE_KEY is empty: nothing to rotate (run set-edge-secrets.sh)"
    [[ -z "$(envval SAP_OAUTH_PREVIOUS_PRIVATE_KEY)" ]] \
      || die "SAP_OAUTH_PREVIOUS_PRIVATE_KEY is still set: finish the last rotation with --drop-previous-key first"
    step "Rotating the issuer key"
    save SAP_OAUTH_PREVIOUS_KEY_ID "$(envval SAP_OAUTH_KEY_ID)"
    save SAP_OAUTH_PREVIOUS_PRIVATE_KEY "$(envval SAP_OAUTH_PRIVATE_KEY)"
    new_key
    print_public "EXTERNAL_OAUTH_RSA_PUBLIC_KEY" SAP_OAUTH_PRIVATE_KEY
    next_steps_integration "_2 for the rotation"
    info "then push: bash apps/sap/scripts/set-edge-secrets.sh"
    exit 0 ;;
  drop)
    step "Clearing SAP_OAUTH_PREVIOUS_* in $ENV_FILE"
    ENV_SET_ALLOW_EMPTY=1 save SAP_OAUTH_PREVIOUS_KEY_ID ""
    ENV_SET_ALLOW_EMPTY=1 save SAP_OAUTH_PREVIOUS_PRIVATE_KEY ""
    worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-sap}"
    info "Remove them from the edge (and UNSET EXTERNAL_OAUTH_RSA_PUBLIC_KEY_2, create-oauth-integration.sql):"
    for k in SAP_OAUTH_PREVIOUS_KEY_ID SAP_OAUTH_PREVIOUS_PRIVATE_KEY; do
      info "  (cd packages/sap-edge && npx wrangler secret delete $k --name $worker ${ENVFLAG[*]+${ENVFLAG[*]}})"
    done
    exit 0 ;;
esac

case "$mode" in
  external-oauth|keypair-service|pat) ;;
  local-pat) die "SAP_AUTH_MODE=local-pat is local dev only; never push it to a deployed edge" ;;
  *) die "SAP_AUTH_MODE=$mode (expected external-oauth, keypair-service or pat)" ;;
esac
# Dev and e2e-only switches never reach a deployed edge.
[[ "$(envval SAP_ALLOW_LOCALHOST_ORIGIN)" != 1 ]] || die "SAP_ALLOW_LOCALHOST_ORIGIN=1 is dev only; remove it from $ENV_FILE"
edge="$(envval SAP_EDGE_URL)"
if [[ -n "$edge" ]]; then host="${edge#https://}"; reject_pages_dev_host "${host%%/*}"; fi
WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-agents-embed-sap}"
[[ "$ACTION" == generate ]] || require_worker "$WORKER" "$EDGE_DIR" "$CREATE"

# Generated once and saved, so rotating any of them is an explicit edit.
for key in EDGE_SESSION_SECRET SAP_SHARED_SECRET; do
  if [[ -z "$(envval "$key")" ]]; then
    save "$key" "$(openssl rand -base64 48 | tr -d '\n/+=')"
    echo "  generated $key and saved it to $ENV_FILE"
  fi
done
if [[ "$mode" == external-oauth && -z "$(envval SAP_OAUTH_PRIVATE_KEY)" ]]; then
  new_key
  print_public "EXTERNAL_OAUTH_RSA_PUBLIC_KEY" SAP_OAUTH_PRIVATE_KEY
  next_steps_integration ""
fi
if [[ "$ACTION" == generate ]]; then echo "ok"; exit 0; fi

put_val() {
  local key="$1" required="$2" val="$3"
  if [[ -z "$val" ]]; then
    [[ "$required" == 1 ]] && die "$key is empty in $ENV_FILE"
    echo "  skip  $key (unset)"; return 0
  fi
  (cd "$EDGE_DIR" && printf '%s' "$val" | npx wrangler secret put "$key" --name "$WORKER" ${ENVFLAG[@]+"${ENVFLAG[@]}"} >/dev/null)
  echo "  set   $key"
}
put() { put_val "$1" "$2" "$(envval "$1")"; }

put SPCS_BASE 1
put SPCS_PAT 1
put ALLOWED_ORIGIN 1
put SAP_AUTH_MODE 1
put EDGE_SESSION_SECRET 1
put SAP_SHARED_SECRET 1
if [[ "$mode" == external-oauth ]]; then
  umap="$(envval SAP_USER_MAP)"
  if [[ -n "$umap" ]]; then
    printf '%s' "$umap" | python3 -c 'import json,sys; v=json.load(sys.stdin); sys.exit(0 if isinstance(v,dict) and all(isinstance(x,str) and x.strip() for x in v.values()) else 1)' 2>/dev/null \
      || die "SAP_USER_MAP must be a JSON object of <SID>/<client>/<BNAME> to LOGIN_NAME"
  fi
  [[ -n "$(envval SAP_JWT_ISSUERS)" ]] || die "SAP_JWT_ISSUERS is empty: run setup-pse.sh --write first"
  python3 -c 'import json,sys; v=json.loads(sys.argv[1]); sys.exit(0 if isinstance(v,dict) and v else 1)' "$(envval SAP_JWT_ISSUERS)" 2>/dev/null \
    || die "SAP_JWT_ISSUERS must be a non-empty JSON object keyed by the ABAP JWT iss"
  jaud="$(envval SAP_JWT_AUDIENCE)"
  [[ "$jaud" =~ ^https://[^/]+$ ]] || die "SAP_JWT_AUDIENCE must be a bare https origin (normally SAP_EDGE_URL)"
  put SAP_JWT_ISSUERS 1
  put_val SAP_JWT_AUDIENCE 1 "$jaud"
  put SAP_MAP_EMAIL 0
  iss="$(oauth_issuer)"
  [[ "$iss" =~ ^https://[^/]+$ ]] || die "SAP_OAUTH_ISSUER (or SAP_EDGE_URL) must be a bare https origin"
  put_val SAP_OAUTH_ISSUER 1 "$iss"
  put_val SAP_OAUTH_AUDIENCE 1 "$(oauth_audience)"
  put_val SAP_OAUTH_ROLE 1 "$(oauth_role)"
  put SAP_OAUTH_KEY_ID 1
  put SAP_OAUTH_PRIVATE_KEY 1
  put SAP_OAUTH_PREVIOUS_KEY_ID 0
  put SAP_OAUTH_PREVIOUS_PRIVATE_KEY 0
  put SAP_USER_MAP 0
  # Work Zone (optional): all three, or none.
  xs=0; for k in SAP_XSUAA_JWKS SAP_XSUAA_ISSUER SAP_XSUAA_AUDIENCE; do [[ -n "$(envval "$k")" ]] && xs=$((xs+1)); done
  if (( xs > 0 )); then
    (( xs == 3 )) || die "SAP_XSUAA_JWKS, SAP_XSUAA_ISSUER and SAP_XSUAA_AUDIENCE must be set together"
    python3 -c 'import json,sys; v=json.loads(sys.argv[1]); sys.exit(0 if isinstance(v.get("keys"),list) and v["keys"] else 1)' "$(envval SAP_XSUAA_JWKS)" 2>/dev/null \
      || die "SAP_XSUAA_JWKS must be a JSON object with a non-empty keys array"
    put SAP_XSUAA_JWKS 1; put SAP_XSUAA_ISSUER 1; put SAP_XSUAA_AUDIENCE 1; put SAP_XSUAA_SCOPE 0
  fi
fi
echo "ok"
