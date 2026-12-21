#!/usr/bin/env bash
# Grant a Jira role the use of its agent: USAGE on the agent's database, schema and the agent itself, and on the
# warehouse. Plan only (prints the SQL) unless --apply, which runs it as ACCOUNTADMIN after the account check.
#   bash apps/jira/scripts/grant-agent.sh [-c <conn>] [--portal [--register-key]] [--agent DB.SCHEMA.AGENT] [--warehouse WH] [--apply]
#   default   role AGENTS_JIRA_USER, agent DEFAULT_AGENT_FQN
#   --portal  role AGENTS_JIRA_PORTAL, agent JIRA_PORTAL_AGENT_FQN (an agent safe for portal customers; grant it nothing else)
#   --register-key  with --portal: also set RSA_PUBLIC_KEY on AGENTS_JIRA_PORTAL_SVC from the public half of
#             JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE (or JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY); refuses when another key is set
#   --warehouse  defaults to JIRA_QUERY_WAREHOUSE
# The objects the agent's tools read (semantic views, search services, their warehouse if another) still need their own
# grants: a missing one shows as TOOL_NOT_ACCESSIBLE in the chat. GRANT is idempotent; nothing is revoked.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/guard.sh
source "$ROOT/scripts/lib/guard.sh"
# shellcheck source=lib/names.sh
source "$ROOT/apps/jira/scripts/lib/names.sh"

CONN=""; APPLY=0; PORTAL=0; AGENT=""; WH=""; REGISTER_KEY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --portal) PORTAL=1; shift ;;
    --register-key) REGISTER_KEY=1; shift ;;
    --agent) AGENT="${2:?--agent needs DB.SCHEMA.AGENT}"; shift 2 ;;
    --warehouse) WH="${2:?--warehouse needs a name}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/jira/.env.example)"
(( REGISTER_KEY == 0 || PORTAL )) || die "--register-key is for --portal (the portal user's key)"
if (( PORTAL )); then
  ROLE="$JIRA_PORTAL_ROLE"; KEY=JIRA_PORTAL_AGENT_FQN
else
  ROLE="$JIRA_USER_ROLE"; KEY=DEFAULT_AGENT_FQN
fi
[[ -n "$AGENT" ]] || AGENT="$(envval "$KEY")"
[[ -n "$AGENT" ]] || die "$KEY is empty in $ENV_FILE (or pass --agent DB.SCHEMA.AGENT)"
id='[A-Za-z_][A-Za-z0-9_$]*'
[[ "$AGENT" =~ ^${id}\.${id}\.${id}$ ]] || die "agent \"$AGENT\" must be DB.SCHEMA.AGENT with plain identifiers"
[[ -n "$WH" ]] || WH="$(envval JIRA_QUERY_WAREHOUSE)"
[[ -n "$WH" ]] || die "no warehouse: set JIRA_QUERY_WAREHOUSE in $ENV_FILE or pass --warehouse"
[[ "$WH" =~ ^${id}$ ]] || die "warehouse \"$WH\" is not a plain identifier"
DB="${AGENT%%.*}"; SCHEMA="${AGENT%.*}"

stmts=(
  "GRANT USAGE ON DATABASE ${DB} TO ROLE ${ROLE}"
  "GRANT USAGE ON SCHEMA ${SCHEMA} TO ROLE ${ROLE}"
  "GRANT USAGE ON AGENT ${AGENT} TO ROLE ${ROLE}"
  "GRANT USAGE ON WAREHOUSE ${WH} TO ROLE ${ROLE}"
)
PUB=""; FP=""
if (( REGISTER_KEY )); then
  command -v openssl >/dev/null || die "openssl not found on PATH"
  pem="$(envval JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY)"
  if [[ -z "$pem" ]]; then
    kf="$(envval JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE)"
    [[ -n "$kf" ]] || die "--register-key needs JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE (or JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY) in $ENV_FILE"
    [[ -r "$kf" ]] || die "cannot read JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE ($kf)"
    pem="$(cat "$kf")"
  fi
  # The .env form keeps newlines as literal \n.
  pem="$(printf '%s\n' "$pem" | awk '{ gsub(/\\n/, "\n"); print }')"
  PUB="$(printf '%s\n' "$pem" | openssl pkey -pubout 2>/dev/null | grep -v -- '-----' | tr -d '\n' || true)"
  [[ -n "$PUB" ]] || die "the portal private key does not parse (an encrypted key is not supported)"
  FP="SHA256:$(printf '%s\n' "$pem" | openssl pkey -pubout -outform DER 2>/dev/null | openssl dgst -sha256 -binary | openssl enc -base64)"
fi
if (( APPLY == 0 )); then
  step "Plan for ${ROLE} (pass --apply to run as ACCOUNTADMIN):"
  printf '  %s;\n' "${stmts[@]}"
  (( REGISTER_KEY == 0 )) || printf '  ALTER USER %s SET RSA_PUBLIC_KEY = '"'"'<public key %s>'"'"';\n' "$JIRA_PORTAL_USER" "$FP"
  exit 0
fi
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"
require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
if (( REGISTER_KEY )); then
  have="$(snow_sql --format json -q "DESC USER ${JIRA_PORTAL_USER}" 2>/dev/null | python3 -c '
import json, sys
try: rows = json.load(sys.stdin)
except ValueError: rows = []
p = {r.get("property"): r.get("value") for r in rows if isinstance(r, dict)}
v = p.get("RSA_PUBLIC_KEY_FP")
print("" if v in (None, "null") else v)' || true)"
  if [[ -z "$have" ]]; then
    stmts+=("ALTER USER ${JIRA_PORTAL_USER} SET RSA_PUBLIC_KEY = '${PUB}'")
  elif [[ "$have" == "$FP" ]]; then
    info "the portal key is already registered on ${JIRA_PORTAL_USER}"
  else
    die "${JIRA_PORTAL_USER} has another RSA_PUBLIC_KEY (${have}); rotate it by hand (RSA_PUBLIC_KEY_2), then re-run"
  fi
fi
SQL="$(mktemp -t agents_jira_grants.XXXXXX)"
trap 'rm -f "$SQL"' EXIT
{ echo "USE ROLE ACCOUNTADMIN;"; printf '%s;\n' "${stmts[@]}"; } > "$SQL"
step "Granting ${AGENT} and ${WH} to ${ROLE}"
snow_sql --silent -f "$SQL" >/dev/null || die "the grants failed (does ${ROLE} exist? run bootstrap-snowflake.sql first)"
info "granted; the agent's own tool objects still need their grants (TOOL_NOT_ACCESSIBLE names them)"
echo "ok"
