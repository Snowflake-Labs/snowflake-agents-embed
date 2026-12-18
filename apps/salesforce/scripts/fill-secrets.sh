#!/usr/bin/env bash
# Write the container's Snowflake SECRET values from apps/salesforce/.env. Dry run by default: lists the keys it
# would set, never values. Runs as ACCOUNTADMIN (bootstrap-snowflake.sql owns the secrets).
#   fill-secrets.sh [--apply] [--restart] [-c <conn>]
#   --apply    write the secrets
#   --restart  after --apply, SUSPEND and RESUME the service so it reads the new values
# SECRET_SCHEMA (default CONFIG) and SERVICE (default AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC) env vars select
# another stack; a schema other than CONFIG is created with its secrets and READ grants.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"

APPLY=0; RESTART=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --restart) RESTART=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$RESTART" == 0 || "$APPLY" == 1 ]] || die "--restart needs --apply"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found (copy apps/salesforce/.env.example)"

DB=AGENTS_SFDC_APP_DB
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
SERVICE="${SERVICE:-$DB.PUBLIC.AGENTS_SFDC}"
[[ "$SECRET_SCHEMA" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "SECRET_SCHEMA=$SECRET_SCHEMA (expected an unquoted upper-case identifier)"
MODE="$(envval SALESFORCE_AUTH_MODE)"
case "$MODE" in external-oauth|pat|keypair-service) ;; *) die "SALESFORCE_AUTH_MODE=${MODE:-<empty>} (expected external-oauth, pat or keypair-service)" ;; esac

# Values are held in VALS (parallel to KEYS) and only ever written to the mktemp SQL file. Bash 3.2 safe.
KEYS=(); VALS=()
add() { KEYS+=("$1"); VALS+=("$2"); }
val() { local i; for i in "${!KEYS[@]}"; do [[ "${KEYS[$i]}" == "$1" ]] && { printf '%s' "${VALS[$i]}"; return 0; }; done; return 0; }

add DEFAULT_AGENT_FQN "$(envval DEFAULT_AGENT_FQN)"
[[ -n "$(val DEFAULT_AGENT_FQN)" ]] || die "DEFAULT_AGENT_FQN is empty in $ENV_FILE"
allow="$(envval AGENT_ALLOW_LIST)"; add AGENT_ALLOW_LIST "${allow:-[]}"
[[ "$(val AGENT_ALLOW_LIST)" == \[*\] ]] || die "AGENT_ALLOW_LIST must be a JSON array, e.g. [\"DB.SCHEMA.AGENT\"]"
add ALLOWED_ORIGINS "$(envval ALLOWED_ORIGIN)"
[[ -n "$(val ALLOWED_ORIGINS)" ]] || die "ALLOWED_ORIGIN is empty in $ENV_FILE"
add SALESFORCE_SHARED_SECRET "$(envval SALESFORCE_SHARED_SECRET)"
add SNOWFLAKE_PAT "$(envval SNOWFLAKE_PAT)"
case "$MODE" in
  pat|keypair-service)
    ss="$(val SALESFORCE_SHARED_SECRET)"; (( ${#ss} >= 32 )) || die "$MODE needs SALESFORCE_SHARED_SECRET of at least 32 characters (openssl rand -base64 48)" ;;
esac
[[ "$MODE" != pat || -n "$(val SNOWFLAKE_PAT)" ]] || die "pat mode needs SNOWFLAKE_PAT in $ENV_FILE"
if [[ "$MODE" == external-oauth && -n "$(val SNOWFLAKE_PAT)" ]]; then
  warn "SNOWFLAKE_PAT is set in external-oauth mode: the server then also requires SALESFORCE_SHARED_SECRET (>= 32 chars)"
fi
if [[ "$MODE" == keypair-service ]]; then
  key="$(envval SNOWFLAKE_PRIVATE_KEY)"
  if [[ -z "$key" ]]; then
    kf="$(envval SNOWFLAKE_PRIVATE_KEY_FILE)"
    [[ -n "$kf" && -f "$kf" ]] || die "keypair-service needs SNOWFLAKE_PRIVATE_KEY_FILE (a PEM file) in $ENV_FILE"
    key="$(cat "$kf")"
  fi
  [[ "$key" == *"PRIVATE KEY-----"* ]] || die "SNOWFLAKE_PRIVATE_KEY is not a PEM private key"
  [[ "$key" != *ENCRYPTED* ]] || die "SNOWFLAKE_PRIVATE_KEY is encrypted; the server needs an unencrypted PKCS#8 key"
  add SNOWFLAKE_PRIVATE_KEY "$key"
fi
acct="$(envval SNOWFLAKE_ACCOUNT_NAME)"
[[ -z "$acct" ]] || add SNOWFLAKE_ACCOUNT_NAME "$acct"

# Dollar-quoted literal: no quote or backslash processing, so PEM keys and JSON pass through unchanged.
for i in "${!KEYS[@]}"; do
  [[ "${VALS[$i]}" != *'$$'* ]] || die "${KEYS[$i]} contains \$\$, which cannot be written as a secret literal"
done
sql_str() { printf '$$%s$$' "$1"; }

step "Secrets in $DB.$SECRET_SCHEMA ($MODE)"
for i in "${!KEYS[@]}"; do
  if [[ -z "${VALS[$i]}" ]]; then printf '  empty %s\n' "${KEYS[$i]}"; else printf '  set   %s\n' "${KEYS[$i]}"; fi
done
[[ -n "$acct" ]] || info "SNOWFLAKE_ACCOUNT_NAME left as bootstrap-snowflake.sql set it"
if [[ "$APPLY" == 0 ]]; then
  info "dry run; re-run with --apply to write (add --restart to restart $SERVICE)"
  exit 0
fi

SQL="$(mktemp -t agents_sfdc_secrets.XXXXXX.sql)"
trap 'rm -f "$SQL"' EXIT
chmod 600 "$SQL"
{
  echo "USE ROLE ACCOUNTADMIN;"
  if [[ "$SECRET_SCHEMA" != CONFIG ]]; then
    echo "CREATE SCHEMA IF NOT EXISTS $DB.$SECRET_SCHEMA;"
    for r in AGENTS_SFDC_USER SYSADMIN; do echo "GRANT USAGE ON SCHEMA $DB.$SECRET_SCHEMA TO ROLE $r;"; done
  fi
  for i in "${!KEYS[@]}"; do
    obj="$DB.$SECRET_SCHEMA.${KEYS[$i]}"
    echo "CREATE SECRET IF NOT EXISTS $obj TYPE = GENERIC_STRING SECRET_STRING = '';"
    echo "ALTER SECRET $obj SET SECRET_STRING = $(sql_str "${VALS[$i]}");"
    for r in AGENTS_SFDC_USER SYSADMIN; do echo "GRANT READ ON SECRET $obj TO ROLE $r;"; done
  done
} > "$SQL"
snow sql ${CONN:+-c "$CONN"} --silent --enable-templating none -f "$SQL" >/dev/null || die "writing secrets failed (values are not printed; check the role and object names)"
info "wrote ${#KEYS[@]} secret(s)"

if [[ "$RESTART" == 1 ]]; then
  step "Restarting $SERVICE"
  snow_sql -q "ALTER SERVICE $SERVICE SUSPEND" >/dev/null || die "SUSPEND failed"
  snow_sql -q "ALTER SERVICE $SERVICE RESUME" >/dev/null || die "RESUME failed"
  info "resumed; check: SELECT SYSTEM\$GET_SERVICE_STATUS('$SERVICE')"
else
  info "a running service reads secrets at start: re-run with --restart, or deploy-spcs.sh"
fi
