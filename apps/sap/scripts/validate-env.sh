#!/usr/bin/env bash
# Read-only check of apps/sap/.env. Never prints a value.
#   validate-env.sh [--live] [-c <conn>]
#   --live  also checks the Worker's secret names, probes the edge for drift between .env and what is deployed
#           (/healthz, /session/jwt, /.well-known/jwks.json, /api/config) and asks the SAP system's ICF service
#           (/config and /issuer, read-only, as SAP_DEPLOY_USER) that it is installed and that the signing key
#           matches SAP_JWT_ISSUERS. Probes send no credential to the edge and mint nothing. Read-only Snowflake
#           checks (snow -c, else SNOWFLAKE_CONNECTION; SAP may live in another account): the account,
#           AGENTS_SAP_USER's agent and endpoint grants and no secret grants, and AGENTS_SAP_SVC's network policy.
# VALIDATE_FOR=spcs-create (set by deploy-spcs.sh --create) makes a missing SPCS_BASE or SAP_JWT_ISSUERS a warning.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/sap/.env}"
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/snow.sh"
source "${REPO_ROOT}/apps/sap/scripts/sap.sh"
source "${REPO_ROOT}/apps/sap/scripts/names.sh"
LIVE=0; CONN="${CONN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
need() { [[ -n "$(envval "$1")" ]] && ok "$1" || fail "$1 is missing"; }
minlen() { local v; v="$(envval "$1")"; [[ -z "$v" ]] && return 0; (( ${#v} >= $2 )) && ok "$1 length" || fail "$1 is shorter than $2 chars"; }
origin_ok() { [[ "$1" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; }

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (copy apps/sap/.env.example)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
[[ "$perm" =~ ^[46]00$ ]] && ok ".env permissions $perm" || warn ".env permissions are $perm (chmod 600)"

echo "Core"
need SNOWFLAKE_ACCOUNT
mode="$(envval SAP_AUTH_MODE)"; mode="${mode:-external-oauth}"
case "$mode" in
  local-pat|pat|keypair-service|external-oauth) ok "SAP_AUTH_MODE=$mode" ;;
  *) fail "SAP_AUTH_MODE=$mode (expected local-pat|pat|keypair-service|external-oauth)" ;;
esac
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;; *) fail "NETWORK_MODE=$net" ;; esac

echo "SAP system"
sapurl="$(envval SAP_BASE_URL)"
[[ -z "$sapurl" ]] && fail "SAP_BASE_URL is missing" || { origin_ok "$sapurl" && ok SAP_BASE_URL || fail "SAP_BASE_URL must be a bare https origin with its port, https://<host>:<port>"; }
[[ "$(envval SAP_CLIENT)" =~ ^[0-9]{3}$ ]] && ok SAP_CLIENT || fail "SAP_CLIENT must be the 3-digit client, e.g. 100"
[[ "$(envval SAP_SID)" =~ ^[A-Z][A-Z0-9]{2}$ ]] && ok SAP_SID || fail "SAP_SID must be the 3-character system id, e.g. S4H"
[[ "$(envval SAP_INSECURE_TLS)" == 1 ]] && warn "SAP_INSECURE_TLS=1: the scripts skip TLS verification of the SAP system (self-signed sandbox only)"
[[ -n "$(envval SAP_DEPLOY_USER)" && -n "$(envval SAP_DEPLOY_PASSWORD)" ]] && ok "SAP_DEPLOY_USER / SAP_DEPLOY_PASSWORD" \
  || warn "SAP_DEPLOY_USER / SAP_DEPLOY_PASSWORD unset: deploy-abap.sh, setup-pse.sh and validate-env.sh --live cannot reach the SAP system"
[[ "$(envval SAP_ABAP_PACKAGE)" =~ ^(\$?[A-Z][A-Z0-9_]*)?$ ]] && ok "SAP_ABAP_PACKAGE" || fail "SAP_ABAP_PACKAGE must be a package name such as \$ZSFAGENTS or ZSFAGENTS"

echo "Edge"
# deploy-spcs.sh --create runs before the service (and so its ingress URL) exists; it writes SPCS_BASE itself.
if [[ "${VALIDATE_FOR:-}" == spcs-create && -z "$(envval SPCS_BASE)" ]]; then
  warn "SPCS_BASE is unset (deploy-spcs.sh --create writes the ingress URL)"
else
  need SPCS_BASE
fi
need SPCS_PAT; need ALLOWED_ORIGIN
IFS=',' read -ra origins <<<"$(envval ALLOWED_ORIGIN)"
for o in ${origins[@]+"${origins[@]}"}; do
  o="${o// /}"; [[ -z "$o" ]] && continue
  origin_ok "$o" && ok "ALLOWED_ORIGIN entry $o" || fail "ALLOWED_ORIGIN entry '$o' must be a bare https origin"
done
if [[ "$net" != public ]]; then
  vpc="$(envval SPCS_VPC_SERVICE_ID)"
  [[ -z "$vpc" || "$vpc" == REPLACE_* ]] && fail "SPCS_VPC_SERVICE_ID must be a real id for NETWORK_MODE=$net" || ok SPCS_VPC_SERVICE_ID
fi
minlen EDGE_SESSION_SECRET 32
[[ -z "$(envval EDGE_SESSION_SECRET)" ]] && warn "EDGE_SESSION_SECRET is unset (set-edge-secrets.sh generates it)"
minlen SAP_SHARED_SECRET 32
[[ -z "$(envval SAP_SHARED_SECRET)" && "$mode" != local-pat ]] && warn "SAP_SHARED_SECRET is unset (set-edge-secrets.sh generates it)"
edge="$(envval SAP_EDGE_URL)"
[[ -z "$edge" ]] && fail "SAP_EDGE_URL is missing" || { origin_ok "$edge" && ok SAP_EDGE_URL || fail "SAP_EDGE_URL must be a bare https origin"; }
case "$edge" in *.pages.dev) fail "SAP_EDGE_URL is a pages.dev host; the edge deploys as a Worker" ;; esac

echo "Write-back ceiling"
wb="$(envval SAP_ALLOW_WRITEBACK)"
case "${wb:-false}" in true|false) ok "SAP_ALLOW_WRITEBACK=${wb:-false}" ;; *) fail "SAP_ALLOW_WRITEBACK=$wb (true or false)" ;; esac
IFS=',' read -ra wkinds <<<"$(envval SAP_WRITEBACK_KINDS | tr -d ' ')"
for k in ${wkinds[@]+"${wkinds[@]}"}; do
  [[ ",$SAP_WRITEBACK_KINDS_ALL," == *",$k,"* ]] && ok "SAP_WRITEBACK_KINDS entry $k" || fail "SAP_WRITEBACK_KINDS entry '$k' is not a sap-action kind ($SAP_WRITEBACK_KINDS_ALL)"
done

echo "Auth ($mode)"
case "$mode" in
  external-oauth)
    iss="$(oauth_issuer)"; aud="$(oauth_audience)"; role="$(oauth_role)"
    origin_ok "$iss" && ok "issuer (SAP_OAUTH_ISSUER or SAP_EDGE_URL)" || fail "SAP_OAUTH_ISSUER / SAP_EDGE_URL must be a bare https origin"
    [[ -n "$edge" && -n "$(envval SAP_OAUTH_ISSUER)" && "$iss" != "${edge%/}" ]] && warn "SAP_OAUTH_ISSUER differs from SAP_EDGE_URL (fine for a custom domain; the integration must match it)"
    [[ "$aud" =~ ^https://[a-z0-9.-]+\.snowflakecomputing\.com$ ]] && ok "audience (SAP_OAUTH_AUDIENCE or derived)" \
      || fail "SAP_OAUTH_AUDIENCE must be https://<org>-<account>.snowflakecomputing.com"
    [[ "$role" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && ok "SAP_OAUTH_ROLE=$role" || fail "SAP_OAUTH_ROLE is not a plain identifier"
    if [[ -z "$(envval SAP_OAUTH_PRIVATE_KEY)" ]]; then
      warn "SAP_OAUTH_PRIVATE_KEY is unset (set-edge-secrets.sh generates it)"
    else
      [[ -n "$(public_pem SAP_OAUTH_PRIVATE_KEY)" ]] && ok "SAP_OAUTH_PRIVATE_KEY parses" || fail "SAP_OAUTH_PRIVATE_KEY is not a PKCS#8 private key"
      kid="$(envval SAP_OAUTH_KEY_ID)"
      [[ "$kid" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] && ok SAP_OAUTH_KEY_ID || fail "SAP_OAUTH_KEY_ID must be 1-64 of [A-Za-z0-9_.-]"
    fi
    pk="$(envval SAP_OAUTH_PREVIOUS_KEY_ID)"; pp="$(envval SAP_OAUTH_PREVIOUS_PRIVATE_KEY)"
    [[ -n "$pk" && -z "$pp" || -z "$pk" && -n "$pp" ]] && fail "set SAP_OAUTH_PREVIOUS_KEY_ID and SAP_OAUTH_PREVIOUS_PRIVATE_KEY together"
    [[ -n "$pp" ]] && warn "a key rotation is in progress (SAP_OAUTH_PREVIOUS_* set; finish with set-edge-secrets.sh --drop-previous-key)"
    jaud="$(envval SAP_JWT_AUDIENCE)"
    origin_ok "$jaud" && ok "SAP_JWT_AUDIENCE" || fail "SAP_JWT_AUDIENCE must be a bare https origin (normally SAP_EDGE_URL)"
    if [[ -z "$(envval SAP_JWT_ISSUERS)" && "${VALIDATE_FOR:-}" == spcs-create ]]; then
      # The container never reads it; the edge does, and set-edge-secrets.sh refuses to push without it.
      warn "SAP_JWT_ISSUERS is empty: run setup-pse.sh --write after deploy-abap.sh --create, before the edge"
    elif [[ -z "$(envval SAP_JWT_ISSUERS)" ]]; then fail "SAP_JWT_ISSUERS is empty: run setup-pse.sh --write after deploy-abap.sh --create"
    else
      python3 -c 'import json,sys; v=json.loads(sys.argv[1]); sys.exit(0 if isinstance(v,dict) and v and all(isinstance(x,dict) and x.get("keys") and all(k.get("kid") and "BEGIN PUBLIC KEY" in k.get("publicKey","") for k in x["keys"]) for x in v.values()) else 1)' "$(envval SAP_JWT_ISSUERS)" 2>/dev/null \
        && ok "SAP_JWT_ISSUERS (issuer, kid and SPKI per key)" || fail "SAP_JWT_ISSUERS must be {\"sap:<SID>/<client>\":{\"keys\":[{\"kid\":...,\"publicKey\":\"<SPKI PEM>\"}]}}"
      sid="$(envval SAP_SID)"; cl="$(envval SAP_CLIENT)"
      [[ "$(envval SAP_JWT_ISSUERS)" == *"sap:$sid/$cl"* ]] && ok "SAP_JWT_ISSUERS lists sap:$sid/$cl" || warn "SAP_JWT_ISSUERS has no entry for sap:$sid/$cl"
    fi
    [[ -n "$(envval SAP_USER_MAP)" || "$(envval SAP_MAP_EMAIL)" == 1 ]] && ok "user mapping (SAP_USER_MAP or SAP_MAP_EMAIL=1)" \
      || warn "neither SAP_USER_MAP nor SAP_MAP_EMAIL=1 is set: the edge refuses every user (403)"
    umap="$(envval SAP_USER_MAP)"
    if [[ -n "$umap" ]]; then
      printf '%s' "$umap" | python3 -c 'import json,sys; v=json.load(sys.stdin); sys.exit(0 if isinstance(v,dict) and all(isinstance(x,str) and x.strip() for x in v.values()) else 1)' 2>/dev/null \
        && ok "SAP_USER_MAP is a JSON object" || fail "SAP_USER_MAP must be a JSON object of <SID>/<client>/<BNAME> to LOGIN_NAME"
    fi ;;
  pat) need SNOWFLAKE_PAT ;;
  keypair-service)
    need SNOWFLAKE_USER
    [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]] && ok SNOWFLAKE_PRIVATE_KEY || fail "SNOWFLAKE_PRIVATE_KEY (or _FILE) is missing" ;;
    # SAP_ALLOW_KEYPAIR=1 is a container env var; deploy-spcs.sh --create adds it to the spec.
esac
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] && warn "ALLOW_INSECURE_AUTH_MODE=1 (dev only)"
[[ "$(envval SAP_ALLOW_LOCALHOST_ORIGIN)" == 1 ]] && warn "SAP_ALLOW_LOCALHOST_ORIGIN=1 (dev only; set-edge-secrets.sh refuses it)"

if (( LIVE )); then
  echo "Live"
  body="$(mktemp)"; trap 'rm -f "$body" "$body.rc"' EXIT

  # Worker secret names (Cloudflare edge only; a Node edge has no Worker).
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-sap}"
  wenv=(); [[ "$net" == public ]] || wenv=(--env privatelink)
  repush="bash apps/sap/scripts/set-edge-secrets.sh --$net"
  names="$(cd "${REPO_ROOT}/packages/sap-edge" && npx wrangler secret list --name "$worker" ${wenv[@]+"${wenv[@]}"} 2>/dev/null || true)"
  if [[ "$names" == *'"name"'* ]]; then
    expect=(SPCS_BASE SPCS_PAT ALLOWED_ORIGIN SAP_AUTH_MODE EDGE_SESSION_SECRET SAP_SHARED_SECRET)
    [[ "$mode" == external-oauth ]] && expect+=(SAP_JWT_ISSUERS SAP_JWT_AUDIENCE SAP_OAUTH_ISSUER SAP_OAUTH_AUDIENCE SAP_OAUTH_ROLE SAP_OAUTH_KEY_ID SAP_OAUTH_PRIVATE_KEY)
    for k in "${expect[@]}"; do
      [[ "$names" == *"\"$k\""* ]] && ok "Worker secret $k" || fail "Worker $worker has no secret $k: $repush"
    done
    k=SAP_ALLOW_LOCALHOST_ORIGIN
    [[ "$names" == *"\"$k\""* ]] && fail "Worker $worker has the dev-only secret $k: npx wrangler secret delete $k --name $worker"
  else
    warn "could not list secrets of Worker $worker (Node edge, not logged in to wrangler, or wrong EDGE_WORKER_NAME); skipped"
  fi

  probe() { local c; c="$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$@" 2>/dev/null || true)"; printf '%s' "${c:-000}"; }
  if [[ -z "$edge" ]]; then fail "SAP_EDGE_URL is required for --live"
  else
    e="${edge%/}"
    origin="$(envval ALLOWED_ORIGIN)"; origin="${origin%%,*}"; origin="${origin// /}"
    code="$(probe "$e/healthz")"
    [[ "$code" == 200 ]] && ok "edge /healthz $code" || fail "edge /healthz $code (SAP_EDGE_URL wrong or edge down)"

    # A junk ABAP token from the edge's own origin: a configured external-oauth edge answers 401 (409 in a service mode,
    # 500 names missing settings). The probe mints nothing.
    code="$(probe -X POST -H "Origin: $e" -H 'Sec-Fetch-Site: same-origin' -H 'Content-Type: application/json' \
      --data "{\"token\":\"junk.token.value\",\"parentOrigin\":\"$origin\"}" "$e/session/jwt")"
    want=401; [[ "$mode" == external-oauth ]] || want=409
    case "$code" in
      "$want") ok "edge /session/jwt refuses a junk token ($code)" ;;
      500) fail "edge misconfigured (/session/jwt 500: $(head -c 160 "$body" | tr -d '\n')); $repush" ;;
      000) fail "edge /session/jwt unreachable" ;;
      *) fail "edge /session/jwt $code (want $want)" ;;
    esac

    code="$(probe "$e/.well-known/jwks.json")"
    if [[ "$mode" == external-oauth ]]; then
      kid="$(envval SAP_OAUTH_KEY_ID)"
      if [[ "$code" == 200 ]] && grep -q "\"kid\":\"$kid\"" "$body"; then ok "edge JWKS publishes SAP_OAUTH_KEY_ID"
      elif [[ "$code" == 200 ]]; then fail "edge JWKS does not publish SAP_OAUTH_KEY_ID (key drift): $repush"
      else fail "edge /.well-known/jwks.json $code in external-oauth mode: $repush"; fi
    else
      [[ "$code" == 404 ]] && ok "edge has no JWKS in $mode mode" || fail "edge /.well-known/jwks.json $code (edge SAP_AUTH_MODE differs from .env?)"
    fi

    # /api/config is proxied without a session, with the edge's SPCS_PAT: it reaches the container.
    # The SPA calls /api same-origin from the edge's /embed/ page, so the probe does too (a cross-site
    # Origin is refused 403 by design). In external-oauth the container has no user token, so it answers
    # 401 {"error":...}; an SPCS ingress refusal is a 401 with "responseType":"ERROR_UNAUTHORIZED".
    code="$(probe -H "Origin: $e" -H 'Sec-Fetch-Site: same-origin' "$e/api/config")"
    case "$code" in
      200)
        ok "edge reaches the container (/api/config 200): SPCS_BASE, SPCS_PAT and SAP_SHARED_SECRET work"
        if grep -q "\"authMode\":\"$mode\"" "$body"; then ok "container SAP_AUTH_MODE=$mode"
        else fail "container auth mode differs from .env SAP_AUTH_MODE=$mode: recreate the service or edit its spec"; fi ;;
      401|403)
        if grep -q 'Forbidden origin' "$body"; then fail "edge rejects its own origin on /api/*: SAP_EDGE_URL is not the edge's public origin"
        elif [[ "$code" == 401 && "$mode" == external-oauth ]] && grep -q '"error":' "$body" && ! grep -q '"responseType"' "$body"; then
          ok "edge reaches the container (/api/config 401 without a user session, expected in $mode mode)"
        else fail "the edge or SPCS refused /api/config ($code): SPCS_PAT drift or expired, AGENTS_SAP_SVC lacks the endpoint role, or SAP_SHARED_SECRET differs between edge and container"; fi ;;
      500) fail "edge misconfigured (/api/config 500: $(head -c 160 "$body" | tr -d '\n')); $repush" ;;
      502|503|504|530) fail "edge cannot reach SPCS (/api/config $code): SPCS_BASE drift or the service is suspended" ;;
      000) fail "edge /api/config unreachable" ;;
      *) fail "edge /api/config $code" ;;
    esac
  fi

  # The SAP system's ICF service. Read-only; the credential goes to curl on stdin, never argv.
  suser="$(envval SAP_DEPLOY_USER)"; spass="$(envval SAP_DEPLOY_PASSWORD)"
  if [[ -z "$sapurl" || -z "$suser" || -z "$spass" ]]; then warn "SAP_BASE_URL / SAP_DEPLOY_USER / SAP_DEPLOY_PASSWORD unset; ICF check skipped"
  elif [[ "$spass" == *'"'* || "$spass" == *'\\'* || "$spass" == *$'\n'* ]]; then fail "SAP_DEPLOY_PASSWORD contains a quote, backslash or newline"
  else
    tls=(); [[ "$(envval SAP_INSECURE_TLS)" == 1 ]] && tls=(-k)
    # icf ROUTE — prints the HTTP code; curl's exit code goes to $body.rc (28 = timed out).
    icf() {
      local rc=0
      printf 'user = "%s:%s"\n' "$suser" "$spass" | curl -sS -K - ${tls[@]+"${tls[@]}"} -o "$body" -w '%{http_code}' --max-time 30 \
        -H 'X-SfAgents: 1' -H 'Sec-Fetch-Site: same-origin' "$sapurl/sap/bc/zsfagents/$1?sap-client=$(envval SAP_CLIENT)" 2>/dev/null || rc=$?
      printf '%s' "$rc" >"$body.rc"
    }
    code="$(icf config)"; [[ -n "$code" ]] || code=000
    case "$code" in
      200)
        ok "ICF /sap/bc/zsfagents/config 200 as the deploy user"
        want_edge="${edge%/}"
        if [[ -n "$want_edge" ]] && grep -q "\"edgeOrigin\":\"$want_edge\"" "$body"; then ok "ZSFAGENTS_CFG EDGE_ORIGIN matches SAP_EDGE_URL"
        else warn "ZSFAGENTS_CFG EDGE_ORIGIN differs from SAP_EDGE_URL (the plugin frames EDGE_ORIGIN): deploy-abap.sh --create seeds it, or edit the row"; fi ;;
      401) fail "ICF /config 401: SAP_DEPLOY_USER / SAP_DEPLOY_PASSWORD are wrong or the password is initial (log on once to change it)" ;;
      403) fail "ICF /config 403: SAP_DEPLOY_USER lacks role ZSFAGENTS_USER (seed.abap assigns SAP_ROLE_USERS)" ;;
      404) fail "ICF /config 404: the node /sap/bc/zsfagents is missing or inactive: deploy-abap.sh --create" ;;
      000)
        if [[ "$(cat "$body.rc" 2>/dev/null)" == 28 ]]; then
          # A firewall that drops packets looks like a timeout; the CAL system accepts only allowlisted IPs.
          fail "SAP system timed out at SAP_BASE_URL: this machine's egress IP is probably not on the system's allowlist (add it to the CAL/cloud security group), or the system is stopped"
        else fail "SAP system unreachable at SAP_BASE_URL (DNS, TLS or connection refused)"; fi ;;
      *) fail "ICF /config $code" ;;
    esac
    if [[ "$mode" == external-oauth ]]; then
      code="$(icf issuer)"
      if [[ "$code" == 200 ]]; then
        sapkid="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("kid",""))' "$body" 2>/dev/null || true)"
        if [[ -n "$sapkid" && "$(envval SAP_JWT_ISSUERS)" == *"\"$sapkid\""* ]]; then ok "SAP_JWT_ISSUERS pins the system's signing key ($sapkid)"
        else fail "SAP_JWT_ISSUERS does not list the system's signing key ${sapkid:-<none>} (key drift): setup-pse.sh --write, then set-edge-secrets.sh"; fi
      else fail "ICF /issuer $code (needs role ZSFAGENTS_ADMIN for the deploy user, and the PSE ZSFAGT created by the first jwt call)"; fi
    fi
  fi

  # Snowflake side, read-only (scripts/lib/live-checks.sh).
  if command -v snow >/dev/null; then
    echo "Snowflake ($(c="$(snow_conn)"; printf 'connection %s' "${c:-default}"))"
    source "${REPO_ROOT}/scripts/lib/live-checks.sh"
    live_snowflake_checks AGENTS_SAP_USER "$(envval DEFAULT_AGENT_FQN)" AGENTS_SAP_SVC "${SERVICE:-$SAP_SERVICE}"
  else
    warn "snow (Snowflake CLI) not on PATH; Snowflake checks skipped"
  fi
fi
echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
