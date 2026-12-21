#!/usr/bin/env bash
# snowflake-oauth only: create the Snowflake OAuth integration AGENTS_TABLEAU_OAUTH that the edge's sign-in broker uses,
# then save its OAUTH_CLIENT_ID (and OAUTH_CLIENT_SECRET) to apps/tableau/.env with env_set. Never echoes the secret.
#   bash apps/tableau/scripts/create-oauth-integration.sh [-c <conn>] [--network-policy NAME] [--any-role] [--apply] [--replace]
# Plan (prints the SQL) unless --apply. An existing AGENTS_TABLEAU_OAUTH is refused unless --replace, which re-creates it
# (a new client id and secret: every user signs in again). OAUTH_REDIRECT_URI defaults to <edge>/oauth/callback
# (TABLEAU_EDGE_URL, else TAB_BASE_URL) and OAUTH_ROLE to AGENTS_TABLEAU_USER; both are written to .env when empty.
# --any-role leaves OAUTH_ROLE empty (session:role-any, OAUTH_ANY_ROLE_MODE = 'ENABLE'). The network policy defaults
# to AGENTS_TABLEAU_INGRESS_POLICY (set-svc-network-policy.sh --apply first). With OAUTH_CLIENT_PRIVATE_KEY (or _FILE)
# set, its public key is registered for the RS256 client assertion and the client secret is saved only when
# OAUTH_CLIENT_SECRET already has a value. Next: fill-dev-secrets.sh, then deploy-spcs.sh --respec (or --create).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/tableau/.env}"
SQL_TEMPLATE="$ROOT/apps/tableau/scripts/create-oauth-integration.sql"
INTEGRATION="AGENTS_TABLEAU_OAUTH"
DEFAULT_ROLE="AGENTS_TABLEAU_USER"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "$ROOT/scripts/lib/env-write.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/guard.sh
source "$ROOT/scripts/lib/guard.sh"
CONN=""; APPLY=0; REPLACE=0; ANY_ROLE=0; POLICY="AGENTS_TABLEAU_INGRESS_POLICY"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --network-policy) POLICY="${2:?--network-policy needs a name}"; shift 2 ;;
    --any-role) ANY_ROLE=1; shift ;;
    --apply) APPLY=1; shift ;;
    --replace) REPLACE=1; shift ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/tableau/.env.example)"
[[ "$POLICY" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "network policy \"$POLICY\" is not a plain identifier"
mode="$(envval TABLEAU_AUTH_MODE)"
[[ "$mode" == snowflake-oauth ]] || warn "TABLEAU_AUTH_MODE=${mode:-<empty>}; ${INTEGRATION} is used only by snowflake-oauth"

EDGE="$(envval TABLEAU_EDGE_URL)"; [[ -n "$EDGE" ]] || EDGE="$(envval TAB_BASE_URL)"
[[ -n "$EDGE" || -z "$(envval TAB_BASE_HOST)" ]] || EDGE="https://$(envval TAB_BASE_HOST)"
EDGE="${EDGE%/}"
REDIRECT="$(envval OAUTH_REDIRECT_URI)"; WRITE_REDIRECT=0
if [[ -z "$REDIRECT" ]]; then
  [[ "$EDGE" =~ ^https://[^/]+$ ]] || die "set TABLEAU_EDGE_URL (or TAB_BASE_URL) to the edge's bare https origin, or OAUTH_REDIRECT_URI (got '${EDGE}')"
  reject_pages_dev_host "${EDGE#https://}"
  REDIRECT="${EDGE}/oauth/callback"; WRITE_REDIRECT=1
fi
[[ "$REDIRECT" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/oauth/callback$ ]] \
  || die "OAUTH_REDIRECT_URI must be https://<edge host>/oauth/callback (got '${REDIRECT}')"

ROLE="$(envval OAUTH_ROLE)"; WRITE_ROLE=0
if (( ANY_ROLE )); then
  [[ -z "$ROLE" ]] || die "OAUTH_ROLE=${ROLE} is set in $ENV_FILE; clear it to use --any-role"
else
  [[ -n "$ROLE" ]] || { ROLE="$DEFAULT_ROLE"; WRITE_ROLE=1; }
  [[ "$ROLE" =~ ^[A-Za-z_][A-Za-z0-9_$]*$ ]] || die "OAUTH_ROLE \"$ROLE\" is not a plain role identifier"
fi

# RS256 client assertion: register the public half of the configured key (the private key never leaves .env).
PUB=""
pem="$(envval OAUTH_CLIENT_PRIVATE_KEY)"
if [[ -z "$pem" ]]; then
  pem_file="$(envval OAUTH_CLIENT_PRIVATE_KEY_FILE)"
  [[ -z "$pem_file" ]] || { [[ -f "$pem_file" ]] || die "OAUTH_CLIENT_PRIVATE_KEY_FILE=$pem_file does not exist"; pem="$(cat "$pem_file")"; }
fi
if [[ -n "$pem" ]]; then
  PUB="$(printf '%s\n' "$pem" | openssl pkey -pubout 2>/dev/null | grep -v '^-' | tr -d '\n' || true)"
  [[ -n "$PUB" ]] || die "OAUTH_CLIENT_PRIVATE_KEY is not a readable private key (openssl pkey failed)"
fi
pem=""

SQL_FILE="$(mktemp "${TMPDIR:-/tmp}/tableau-oauth.XXXXXX")"
CREDS_FILE=""
trap 'rm -f "$SQL_FILE" ${CREDS_FILE:+"$CREDS_FILE"}' EXIT
REDIRECT="$REDIRECT" ROLE="$ROLE" POLICY="$POLICY" ANY_ROLE="$ANY_ROLE" REPLACE="$REPLACE" PUB="$PUB" INTEGRATION="$INTEGRATION" \
  python3 - "$SQL_TEMPLATE" > "$SQL_FILE" <<'PY' || die "could not render $SQL_TEMPLATE"
import os, sys
e = os.environ
sql = open(sys.argv[1], encoding="utf-8").read()
sql = sql.replace("REPLACE_WITH_REDIRECT_URI", e["REDIRECT"]).replace("REPLACE_WITH_NETWORK_POLICY", e["POLICY"])
if e["ANY_ROLE"] == "1":
    sql = sql.replace("OAUTH_ANY_ROLE_MODE = 'DISABLE'", "OAUTH_ANY_ROLE_MODE = 'ENABLE'")
    sql = "\n".join(ln for ln in sql.splitlines() if "PRE_AUTHORIZED_ROLES_LIST" not in ln) + "\n"
else:
    sql = sql.replace("REPLACE_WITH_ROLE", e["ROLE"])
if e["REPLACE"] == "1":
    sql = sql.replace("CREATE SECURITY INTEGRATION IF NOT EXISTS", "CREATE OR REPLACE SECURITY INTEGRATION")
if e["PUB"]:
    sql = sql.rstrip() + "\n\nALTER SECURITY INTEGRATION %s SET OAUTH_CLIENT_RSA_PUBLIC_KEY = '%s';\n" % (e["INTEGRATION"], e["PUB"])
if "REPLACE_WITH_" in sql:
    sys.exit("unrendered placeholder left in the SQL")
sys.stdout.write(sql)
PY

if (( APPLY == 0 )); then
  step "Plan (pass --apply to run):"
  grep -vE '^[[:space:]]*(--|$)' "$SQL_FILE" | sed 's/^/  /'
  info "then save OAUTH_CLIENT_ID$( [[ -n "$PUB" && -z "$(envval OAUTH_CLIENT_SECRET)" ]] || echo ' and OAUTH_CLIENT_SECRET') to $ENV_FILE"
  (( WRITE_REDIRECT )) && info "and OAUTH_REDIRECT_URI=${REDIRECT}"
  (( WRITE_ROLE )) && info "and OAUTH_ROLE=${ROLE}"
  info "The network policy ${POLICY} must exist first (set-svc-network-policy.sh --apply)."
  exit 0
fi
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"
require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
snow_sql --format json -q "SHOW NETWORK POLICIES LIKE '${POLICY}'" | grep -qi -- "\"${POLICY}\"" \
  || die "network policy ${POLICY} does not exist (run set-svc-network-policy.sh --apply, or pass --network-policy)"
if snow_sql --format json -q "SHOW SECURITY INTEGRATIONS LIKE '${INTEGRATION}'" | grep -qi -- "\"${INTEGRATION}\""; then
  (( REPLACE )) || die "${INTEGRATION} already exists; pass --replace to re-create it (new client id and secret: every user signs in again)"
  warn "re-creating ${INTEGRATION} (--replace)"
fi

role_desc="role ${ROLE}"; (( ANY_ROLE == 0 )) || role_desc="any role"
step "Creating ${INTEGRATION} (redirect ${REDIRECT}, ${role_desc}, policy ${POLICY})"
snow_sql -f "$SQL_FILE" >/dev/null || die "CREATE SECURITY INTEGRATION failed (output above)"

step "Saving the client credentials to $ENV_FILE"
CREDS_FILE="$(mktemp)"; chmod 600 "$CREDS_FILE"
snow_sql --format json -q "SELECT SYSTEM\$SHOW_OAUTH_CLIENT_SECRETS('${INTEGRATION}') AS C" > "$CREDS_FILE" \
  || die "could not read the client credentials of ${INTEGRATION}"
read_cred() {
  python3 - "$CREDS_FILE" "$1" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
row = rows[0] if isinstance(rows, list) and rows else {}
raw = row.get("C") or row.get("c") or next(iter(row.values()), "")
val = json.loads(raw).get(sys.argv[2], "") if raw else ""
if not val:
    sys.exit("no %s in SYSTEM$SHOW_OAUTH_CLIENT_SECRETS" % sys.argv[2])
print(val)
PY
}
ENV_SET_VAL="$(read_cred OAUTH_CLIENT_ID)" env_set "$ENV_FILE" OAUTH_CLIENT_ID || die "could not save OAUTH_CLIENT_ID"
info "OAUTH_CLIENT_ID saved"
if [[ -z "$PUB" || -n "$(envval OAUTH_CLIENT_SECRET)" ]]; then
  ENV_SET_VAL="$(read_cred OAUTH_CLIENT_SECRET)" env_set "$ENV_FILE" OAUTH_CLIENT_SECRET || die "could not save OAUTH_CLIENT_SECRET"
  info "OAUTH_CLIENT_SECRET saved (value not printed)"
else
  info "OAUTH_CLIENT_SECRET not saved: the RS256 key in OAUTH_CLIENT_PRIVATE_KEY authenticates the client"
fi
rm -f "$CREDS_FILE"
if (( WRITE_REDIRECT )); then ENV_SET_VAL="$REDIRECT" env_set "$ENV_FILE" OAUTH_REDIRECT_URI; info "OAUTH_REDIRECT_URI=${REDIRECT}"; fi
if (( WRITE_ROLE )); then ENV_SET_VAL="$ROLE" env_set "$ENV_FILE" OAUTH_ROLE; info "OAUTH_ROLE=${ROLE}"; fi
info "Next: fill-dev-secrets.sh, then deploy-spcs.sh --respec (or --create on a first install)."
echo "ok"
