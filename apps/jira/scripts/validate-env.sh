#!/usr/bin/env bash
# Read-only check of apps/jira/.env. Never prints a value.
#   validate-env.sh [--live] [-c <conn>]
#   --live  also checks the Worker's secret names, probes the edge for drift between .env and what is deployed
#           (/healthz, /session/forge, /.well-known/jwks.json, /api/config), asks the Atlassian org admin API
#           (read-only) that JIRA_SITE_URL belongs to JIRA_ORGANISATION_ID and runs Jira, and (with snow) checks
#           Snowflake read-only: the account, AGENTS_JIRA_USER's agent and endpoint grants, no secret grants, and the
#           network policies of AGENTS_JIRA_SVC (and AGENTS_JIRA_PORTAL_SVC with the portal on). Probes send no
#           credential to the edge and mint nothing.
# VALIDATE_FOR=spcs-create (set by deploy-spcs.sh --create) only warns about SPCS_BASE, SPCS_PAT and ALLOWED_ORIGIN,
# which later install steps set.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/jira/.env}"
source "${REPO_ROOT}/scripts/lib/env.sh"
source "${REPO_ROOT}/scripts/lib/snow.sh"
source "${REPO_ROOT}/apps/jira/scripts/lib/jira.sh"
source "${REPO_ROOT}/apps/jira/scripts/lib/names.sh"
LIVE=0; CONN="${CONN:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=1; shift ;;
    -c|--connection) [[ $# -ge 2 ]] || { echo "-c needs a value" >&2; exit 2; }; CONN="$2"; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
ERRORS=0; WARNS=0
ok()   { echo "  ok    $*"; }
warn() { echo "  warn  $*"; WARNS=$((WARNS+1)); }
fail() { echo "  FAIL  $*"; ERRORS=$((ERRORS+1)); }
source "${REPO_ROOT}/scripts/lib/live-checks.sh"
need() { [[ -n "$(envval "$1")" ]] && ok "$1" || fail "$1 is missing"; }
# need_later KEY WHY — like need, but only a warning while deploy-spcs.sh --create runs.
need_later() {
  if [[ "${VALIDATE_FOR:-}" == spcs-create && -z "$(envval "$1")" ]]; then warn "$1 is unset ($2)"; else need "$1"; fi
}
minlen() { local v; v="$(envval "$1")"; [[ -z "$v" ]] && return 0; (( ${#v} >= $2 )) && ok "$1 length" || fail "$1 is shorter than $2 chars"; }
origin_ok() { [[ "$1" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; }

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE (copy apps/jira/.env.example)" >&2; exit 1; }
perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || stat -c '%a' "$ENV_FILE")"
[[ "$perm" =~ ^[46]00$ ]] && ok ".env permissions $perm" || warn ".env permissions are $perm (chmod 600)"

echo "Core"
need SNOWFLAKE_ACCOUNT
mode="$(envval JIRA_AUTH_MODE)"; mode="${mode:-external-oauth}"
case "$mode" in
  local-pat|pat|keypair-service|external-oauth) ok "JIRA_AUTH_MODE=$mode" ;;
  *) fail "JIRA_AUTH_MODE=$mode (expected local-pat|pat|keypair-service|external-oauth)" ;;
esac
net="$(envval NETWORK_MODE)"; net="${net:-public}"
case "$net" in public|hybrid|privatelink) ok "NETWORK_MODE=$net" ;; *) fail "NETWORK_MODE=$net" ;; esac
wh="$(envval JIRA_QUERY_WAREHOUSE)"
[[ -z "$wh" ]] && warn "JIRA_QUERY_WAREHOUSE is unset (deploy-spcs.sh --create needs it for the state table)" \
  || { [[ "$wh" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] && ok JIRA_QUERY_WAREHOUSE || fail "JIRA_QUERY_WAREHOUSE is not a plain identifier"; }

echo "Edge"
need_later SPCS_BASE "deploy-spcs.sh --create saves the ingress URL"
need_later SPCS_PAT "mint-svc-pat.sh --apply, after the service"
need_later ALLOWED_ORIGIN "the Custom UI origin, after deploy-forge.sh --install"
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
minlen JIRA_SHARED_SECRET 32
[[ -z "$(envval JIRA_SHARED_SECRET)" && "$mode" != local-pat ]] && warn "JIRA_SHARED_SECRET is unset (set-edge-secrets.sh generates it)"
edge="$(envval JIRA_EDGE_URL)"
[[ -z "$edge" ]] && fail "JIRA_EDGE_URL is missing" || { origin_ok "$edge" && ok JIRA_EDGE_URL || fail "JIRA_EDGE_URL must be a bare https origin"; }
case "$edge" in *.pages.dev) fail "JIRA_EDGE_URL is a pages.dev host; the edge deploys as a Worker" ;; esac

echo "Forge"
ari="$(envval JIRA_FORGE_APP_ARI)"
[[ "$ari" =~ ^ari:cloud:ecosystem::app/[0-9a-f-]{36}$ ]] && ok JIRA_FORGE_APP_ARI \
  || fail "JIRA_FORGE_APP_ARI must be the full app ARI, ari:cloud:ecosystem::app/<uuid> (forge register)"
[[ -n "$(envval JIRA_ALLOWED_INSTALLATIONS)" ]] && ok JIRA_ALLOWED_INSTALLATIONS \
  || warn "JIRA_ALLOWED_INSTALLATIONS is empty: the edge refuses every Forge call (set it after forge install)"
envs="$(envval JIRA_FORGE_ENVIRONMENTS)"; envs="${envs:-PRODUCTION}"
IFS=',' read -ra fenvs <<<"$envs"
for f in ${fenvs[@]+"${fenvs[@]}"}; do
  f="$(printf '%s' "${f// /}" | tr '[:lower:]' '[:upper:]')"
  case "$f" in PRODUCTION|STAGING|DEVELOPMENT) ok "JIRA_FORGE_ENVIRONMENTS entry $f" ;; *) fail "JIRA_FORGE_ENVIRONMENTS entry '$f' (PRODUCTION, STAGING or DEVELOPMENT)" ;; esac
done
fe="$(envval FORGE_ENVIRONMENT)"; fe="${fe:-production}"
in_csv "$fe" "$envs" && ok "FORGE_ENVIRONMENT=$fe is accepted by the edge" \
  || warn "FORGE_ENVIRONMENT=$fe is not in JIRA_FORGE_ENVIRONMENTS: the edge refuses calls from that deployment"
site="$(envval JIRA_SITE_URL)"
if [[ -n "$site" ]]; then
  [[ -n "$(site_host "$site")" ]] && ok JIRA_SITE_URL || fail "JIRA_SITE_URL must be https://<site>.atlassian.net"
else
  warn "JIRA_SITE_URL is unset (deploy-forge.sh --install and validate-env.sh --live use it)"
fi
[[ -n "$(envval JIRA_ALLOWED_SITES)" ]] && ok JIRA_ALLOWED_SITES || warn "JIRA_ALLOWED_SITES is empty: deploy-forge.sh --install refuses every site"
[[ -n "$(envval JIRA_USERNAME)" && -n "$(envval JIRA_API_TOKEN)" ]] && ok "Forge CLI login (JIRA_USERNAME, JIRA_API_TOKEN)" \
  || warn "JIRA_USERNAME / JIRA_API_TOKEN unset: deploy-forge.sh then needs FORGE_EMAIL / FORGE_API_TOKEN or forge login"

echo "Comment bot"
trig="$(envval JIRA_BOT_TRIGGER)"
[[ -z "$trig" ]] && ok "JIRA_BOT_TRIGGER (default /snowflake)" \
  || { [[ "$trig" =~ ^[^[:space:]]{1,32}$ ]] && ok "JIRA_BOT_TRIGGER=$trig" || fail "JIRA_BOT_TRIGGER must be 1-32 characters without spaces"; }
bk="$(envval JIRA_BOT_WRITEBACK_KINDS | tr -d ' ')"
IFS=',' read -ra bkinds <<<"$bk"
for k in ${bkinds[@]+"${bkinds[@]}"}; do
  [[ ",$JIRA_WRITEBACK_KINDS_ALL," == *",$k,"* ]] && ok "JIRA_BOT_WRITEBACK_KINDS entry $k" \
    || fail "JIRA_BOT_WRITEBACK_KINDS entry '$k' is not a jira-action kind"
done

echo "Auth ($mode)"
case "$mode" in
  external-oauth)
    iss="$(oauth_issuer)"; aud="$(oauth_audience)"; role="$(oauth_role)"
    origin_ok "$iss" && ok "issuer (JIRA_OAUTH_ISSUER or JIRA_EDGE_URL)" || fail "JIRA_OAUTH_ISSUER / JIRA_EDGE_URL must be a bare https origin"
    [[ -n "$edge" && -n "$(envval JIRA_OAUTH_ISSUER)" && "$iss" != "${edge%/}" ]] && warn "JIRA_OAUTH_ISSUER differs from JIRA_EDGE_URL (fine for a custom domain; the integration must match it)"
    [[ "$aud" =~ ^https://[a-z0-9.-]+\.snowflakecomputing\.com$ ]] && ok "audience (JIRA_OAUTH_AUDIENCE or derived)" \
      || fail "JIRA_OAUTH_AUDIENCE must be https://<org>-<account>.snowflakecomputing.com"
    [[ "$role" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && ok "JIRA_OAUTH_ROLE=$role" || fail "JIRA_OAUTH_ROLE is not a plain identifier"
    if [[ -z "$(envval JIRA_OAUTH_PRIVATE_KEY)" ]]; then
      warn "JIRA_OAUTH_PRIVATE_KEY is unset (set-edge-secrets.sh generates it)"
    else
      [[ -n "$(public_pem JIRA_OAUTH_PRIVATE_KEY)" ]] && ok "JIRA_OAUTH_PRIVATE_KEY parses" || fail "JIRA_OAUTH_PRIVATE_KEY is not a PKCS#8 private key"
      kid="$(envval JIRA_OAUTH_KEY_ID)"
      [[ "$kid" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] && ok JIRA_OAUTH_KEY_ID || fail "JIRA_OAUTH_KEY_ID must be 1-64 of [A-Za-z0-9_.-]"
    fi
    pk="$(envval JIRA_OAUTH_PREVIOUS_KEY_ID)"; pp="$(envval JIRA_OAUTH_PREVIOUS_PRIVATE_KEY)"
    [[ -n "$pk" && -z "$pp" || -z "$pk" && -n "$pp" ]] && fail "set JIRA_OAUTH_PREVIOUS_KEY_ID and JIRA_OAUTH_PREVIOUS_PRIVATE_KEY together"
    [[ -n "$pp" ]] && warn "a key rotation is in progress (JIRA_OAUTH_PREVIOUS_* set; finish with set-edge-secrets.sh --drop-previous-key)"
    umap="$(envval JIRA_USER_MAP)"
    if [[ -n "$umap" ]]; then
      printf '%s' "$umap" | python3 -c 'import json,sys; v=json.load(sys.stdin); sys.exit(0 if isinstance(v,dict) and all(isinstance(x,str) and x.strip() for x in v.values()) else 1)' 2>/dev/null \
        && ok "JIRA_USER_MAP is a JSON object" || fail "JIRA_USER_MAP must be a JSON object of accountId to LOGIN_NAME"
    fi ;;
  pat) need SNOWFLAKE_PAT ;;
  keypair-service)
    need SNOWFLAKE_USER
    [[ -n "$(envval SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval SNOWFLAKE_PRIVATE_KEY_FILE)" ]] && ok SNOWFLAKE_PRIVATE_KEY || fail "SNOWFLAKE_PRIVATE_KEY (or _FILE) is missing" ;;
    # JIRA_ALLOW_KEYPAIR=1 is a container env var; deploy-spcs.sh --create adds it to the spec.
esac
portal="$(envval JIRA_PORTAL_AUTH_MODE)"; portal="${portal:-off}"
case "$portal" in
  off) ok "JIRA_PORTAL_AUTH_MODE=off" ;;
  keypair-service)
    ok "JIRA_PORTAL_AUTH_MODE=keypair-service"; need JIRA_PORTAL_SNOWFLAKE_USER; need JIRA_PORTAL_AGENT_FQN
    [[ -n "$(envval JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY)" || -n "$(envval JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE)" ]] \
      && ok JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY || fail "JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY (or _FILE) is missing" ;;
  *) fail "JIRA_PORTAL_AUTH_MODE=$portal (expected off or keypair-service)" ;;
esac
[[ "$(envval ALLOW_INSECURE_AUTH_MODE)" == 1 ]] && warn "ALLOW_INSECURE_AUTH_MODE=1 (dev only)"
[[ "$(envval JIRA_ALLOW_TEST_JIRA_API)" == 1 ]] && warn "JIRA_ALLOW_TEST_JIRA_API=1 (local dev only; the server refuses it in production)"
[[ "$(envval JIRA_ALLOW_LOCALHOST_ORIGIN)" == 1 ]] && warn "JIRA_ALLOW_LOCALHOST_ORIGIN=1 (dev only; set-edge-secrets.sh refuses it)"
[[ -n "$(envval JIRA_FIT_JWKS_URL)" || "$(envval JIRA_ALLOW_TEST_FIT_ISSUER)" == 1 ]] && fail "JIRA_FIT_JWKS_URL / JIRA_ALLOW_TEST_FIT_ISSUER are e2e only; remove them from .env"

if (( LIVE )); then
  echo "Live"
  body="$(mktemp)"; trap 'rm -f "$body"' EXIT

  # Worker secret names (Cloudflare edge only; a Node edge has no Worker).
  worker="$(envval EDGE_WORKER_NAME)"; worker="${worker:-agents-embed-jira}"
  wenv=(); [[ "$net" == public ]] || wenv=(--env privatelink)
  repush="bash apps/jira/scripts/set-edge-secrets.sh --$net"
  names="$(cd "${REPO_ROOT}/packages/jira-edge" && npx wrangler secret list --name "$worker" ${wenv[@]+"${wenv[@]}"} 2>/dev/null || true)"
  if [[ "$names" == *'"name"'* ]]; then
    expect=(SPCS_BASE SPCS_PAT ALLOWED_ORIGIN JIRA_AUTH_MODE EDGE_SESSION_SECRET JIRA_SHARED_SECRET JIRA_FORGE_APP_ARI JIRA_ALLOWED_INSTALLATIONS)
    [[ "$mode" == external-oauth ]] && expect+=(JIRA_OAUTH_ISSUER JIRA_OAUTH_AUDIENCE JIRA_OAUTH_ROLE JIRA_OAUTH_KEY_ID JIRA_OAUTH_PRIVATE_KEY)
    for k in "${expect[@]}"; do
      [[ "$names" == *"\"$k\""* ]] && ok "Worker secret $k" || fail "Worker $worker has no secret $k: $repush"
    done
    for k in JIRA_ALLOW_LOCALHOST_ORIGIN JIRA_FIT_JWKS_URL JIRA_ALLOW_TEST_FIT_ISSUER; do
      [[ "$names" == *"\"$k\""* ]] && fail "Worker $worker has the dev/e2e-only secret $k: npx wrangler secret delete $k --name $worker"
    done
  else
    warn "could not list secrets of Worker $worker (Node edge, not logged in to wrangler, or wrong EDGE_WORKER_NAME); skipped"
  fi

  probe() { local c; c="$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$@" 2>/dev/null || true)"; printf '%s' "${c:-000}"; }
  if [[ -z "$edge" ]]; then fail "JIRA_EDGE_URL is required for --live"
  else
    e="${edge%/}"
    origin="$(envval ALLOWED_ORIGIN)"; origin="${origin%%,*}"; origin="${origin// /}"
    code="$(probe "$e/healthz")"
    [[ "$code" == 200 ]] && ok "edge /healthz $code" || fail "edge /healthz $code (JIRA_EDGE_URL wrong or edge down)"

    # No FIT: a configured edge answers 401; 500 names missing settings.
    code="$(probe -X POST -H 'Content-Type: application/json' --data '{}' "$e/session/forge")"
    case "$code" in
      401) ok "edge /session/forge refuses a call without a Forge token (401)" ;;
      500) fail "edge misconfigured (/session/forge 500: $(head -c 160 "$body" | tr -d '\n')); $repush" ;;
      000) fail "edge /session/forge unreachable" ;;
      *) fail "edge /session/forge $code (want 401)" ;;
    esac

    code="$(probe "$e/.well-known/jwks.json")"
    if [[ "$mode" == external-oauth ]]; then
      kid="$(envval JIRA_OAUTH_KEY_ID)"
      if [[ "$code" == 200 ]] && grep -q "\"kid\":\"$kid\"" "$body"; then ok "edge JWKS publishes JIRA_OAUTH_KEY_ID"
      elif [[ "$code" == 200 ]]; then fail "edge JWKS does not publish JIRA_OAUTH_KEY_ID (key drift): $repush"
      else fail "edge /.well-known/jwks.json $code in external-oauth mode: $repush"; fi
    else
      [[ "$code" == 404 ]] && ok "edge has no JWKS in $mode mode" || fail "edge /.well-known/jwks.json $code (edge JIRA_AUTH_MODE differs from .env?)"
    fi

    # /api/config is proxied without a session, with the edge's SPCS_PAT: it reaches the container.
    # In external-oauth the container has no user token, so it answers 401 {"error":...}; an SPCS
    # ingress refusal is a 401 with "responseType":"ERROR_UNAUTHORIZED" and no "error" key.
    code="$(probe -H "Origin: $origin" "$e/api/config")"
    case "$code" in
      200)
        ok "edge reaches the container (/api/config 200): SPCS_BASE, SPCS_PAT and JIRA_SHARED_SECRET work"
        if grep -q "\"authMode\":\"$mode\"" "$body"; then ok "container JIRA_AUTH_MODE=$mode"
        else fail "container auth mode differs from .env JIRA_AUTH_MODE=$mode: recreate the service or edit its spec"; fi ;;
      401|403)
        if grep -q 'Forbidden origin' "$body"; then fail "edge rejects ALLOWED_ORIGIN on /api/*: $repush"
        elif [[ "$code" == 401 && "$mode" == external-oauth ]] && grep -q '"error":' "$body" && ! grep -q '"responseType"' "$body"; then
          ok "edge reaches the container (/api/config 401 without a user session, expected in $mode mode)"
        else fail "the edge or SPCS refused /api/config ($code): SPCS_PAT drift or expired, AGENTS_JIRA_SVC lacks the endpoint role, or JIRA_SHARED_SECRET differs between edge and container"; fi ;;
      500) fail "edge misconfigured (/api/config 500: $(head -c 160 "$body" | tr -d '\n')); $repush" ;;
      502|503|504|530) fail "edge cannot reach SPCS (/api/config $code): SPCS_BASE drift or the service is suspended" ;;
      000) fail "edge /api/config unreachable" ;;
      *) fail "edge /api/config $code" ;;
    esac
  fi

  # Atlassian org: the site must be one of the org's Jira workspaces. Read-only; the key goes to curl on stdin.
  org="$(envval JIRA_ORGANISATION_ID)"; akey="$(envval JIRA_API_KEY)"; shost="$(site_host "$site")"
  if [[ -z "$org" || -z "$akey" ]]; then warn "JIRA_ORGANISATION_ID / JIRA_API_KEY unset; org workspace check skipped"
  elif [[ -z "$shost" ]]; then fail "JIRA_SITE_URL is required for the org workspace check"
  elif ! [[ "$org" =~ ^[A-Za-z0-9-]{8,64}$ ]]; then fail "JIRA_ORGANISATION_ID has unexpected characters"
  elif ! curl_cfg_safe "$akey"; then fail "JIRA_API_KEY contains a quote, backslash or newline"
  else
    pages="$(mktemp -d)"; trap 'rm -f "$body"; rm -rf "$pages"' EXIT
    cursor=""; n=0; code=200
    while (( n < 20 )); do
      n=$((n+1))
      req="{}"; [[ -z "$cursor" ]] || req="$(CURSOR="$cursor" python3 -c 'import json,os; print(json.dumps({"cursor": os.environ["CURSOR"]}))')"
      code="$(ATL_CURL_CONFIG="header = \"Authorization: Bearer ${akey}\"" atl_curl -sS -o "$pages/$n.json" -w '%{http_code}' --max-time 20 \
        -X POST -H 'Accept: application/json' -H 'Content-Type: application/json' --data "$req" \
        "https://api.atlassian.com/admin/v2/orgs/${org}/workspaces" 2>/dev/null || true)"
      [[ "$code" == 200 ]] || break
      cursor="$(python3 - "$pages/$n.json" <<'PY'
import json, sys, urllib.parse
nxt = ((json.load(open(sys.argv[1])).get('links') or {}).get('next') or '')
if nxt.startswith('http'):
    nxt = (urllib.parse.parse_qs(urllib.parse.urlparse(nxt).query).get('cursor') or [''])[0]
print(nxt)
PY
)" || cursor=""
      [[ -n "$cursor" ]] || break
    done
    case "$code" in
      200)
        products="$(python3 - "$shost" "$pages" <<'PY'
import glob, json, os, sys, urllib.parse
host, keys = sys.argv[1], set()
for f in glob.glob(os.path.join(sys.argv[2], '*.json')):
    for w in json.load(open(f)).get('data') or []:
        a = w.get('attributes') or {}
        url = a.get('hostUrl') or ''
        h = (urllib.parse.urlparse(url).hostname if '//' in url else url.split('/')[0]) or ''
        if h.lower() == host:
            keys.add(str(a.get('typeKey') or ''))
print(','.join(sorted(k for k in keys if k)))
PY
)"
        if [[ -z "$products" ]]; then fail "site $shost is not a workspace of org JIRA_ORGANISATION_ID (wrong site or org)"
        else
          ok "site $shost belongs to the org ($products)"
          [[ ",$products," == *",jira-software,"* ]] && ok "site $shost runs jira-software" || fail "site $shost lists no jira-software workspace"
          [[ ",$products," == *",jira-servicedesk,"* ]] && ok "site $shost runs jira-servicedesk" \
            || warn "site $shost has no jira-servicedesk workspace: the service-desk portal features are unavailable"
        fi ;;
      401|403) fail "Atlassian admin API refused JIRA_API_KEY ($code): expired, or missing the read:workspaces:admin scope" ;;
      404) fail "Atlassian admin API: org JIRA_ORGANISATION_ID not found (404)" ;;
      000) fail "Atlassian admin API unreachable" ;;
      *) fail "Atlassian admin API workspaces $code" ;;
    esac
  fi

  # Snowflake, read-only: the account, the end-user role's grants and the service users' network policies.
  if command -v snow >/dev/null; then
    echo "Snowflake"
    live_snowflake_checks "$JIRA_USER_ROLE" "$(envval DEFAULT_AGENT_FQN)" "$JIRA_SVC_USER" "$JIRA_SERVICE"
    if [[ "$portal" == keypair-service ]]; then
      puser="$(envval JIRA_PORTAL_SNOWFLAKE_USER)"
      live_snowflake_checks "$JIRA_PORTAL_ROLE" "$(envval JIRA_PORTAL_AGENT_FQN)" "${puser:-$JIRA_PORTAL_USER}" ""
    fi
  else
    warn "snow not found on PATH; Snowflake checks skipped"
  fi
fi
echo
(( WARNS )) && echo "$WARNS warning(s)"
[[ "$ERRORS" == 0 ]] || { echo "$ERRORS error(s)"; exit 1; }
echo "ok"
