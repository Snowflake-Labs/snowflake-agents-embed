#!/usr/bin/env bash
# Write the container's Snowflake SECRET values from apps/jira/.env. Dry run by default: lists the keys it would set,
# never values. Runs as ACCOUNTADMIN (bootstrap-snowflake.sql owns the secrets). Every secret the spec mounts is
# written, empty when the mode does not use it, so a mode switch leaves no stale credential behind.
#   fill-secrets.sh [--apply] [--restart] [-c <conn>]
#   --apply    write the secrets
#   --restart  after --apply, SUSPEND and RESUME the service so it reads the new values
# SECRET_SCHEMA (default CONFIG) and SERVICE (default AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA) env vars select
# another stack; a schema other than CONFIG is created with its secrets and READ grants.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/scripts/lib/snow.sh"
source "$ROOT/apps/jira/scripts/lib/names.sh"

APPLY=0; RESTART=0; CONN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --restart) RESTART=1; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$RESTART" == 0 || "$APPLY" == 1 ]] || die "--restart needs --apply"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found (copy apps/jira/.env.example)"

DB="$JIRA_DB"
SECRET_SCHEMA="${SECRET_SCHEMA:-CONFIG}"
SERVICE="${SERVICE:-$JIRA_SERVICE}"
[[ "$SECRET_SCHEMA" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "SECRET_SCHEMA=$SECRET_SCHEMA (expected an unquoted upper-case identifier)"
MODE="$(envval JIRA_AUTH_MODE)"; MODE="${MODE:-external-oauth}"
case "$MODE" in external-oauth|pat|keypair-service) ;; *) die "JIRA_AUTH_MODE=$MODE (expected external-oauth, pat or keypair-service)" ;; esac
PORTAL="$(envval JIRA_PORTAL_AUTH_MODE)"; PORTAL="${PORTAL:-off}"
case "$PORTAL" in off|keypair-service) ;; *) die "JIRA_PORTAL_AUTH_MODE=$PORTAL (expected off or keypair-service)" ;; esac

# Values are held in VALS (parallel to KEYS) and only ever written to the mktemp SQL file. Bash 3.2 safe.
KEYS=(); VALS=()
add() { KEYS+=("$1"); VALS+=("$2"); }
val() { local i; for i in "${!KEYS[@]}"; do [[ "${KEYS[$i]}" == "$1" ]] && { printf '%s' "${VALS[$i]}"; return 0; }; done; return 0; }
# read_pem KEY FILE_KEY — the PEM from KEY, else from the file FILE_KEY names. Unencrypted PKCS#8 only.
read_pem() {
  local key kf
  key="$(envval "$1")"
  if [[ -z "$key" ]]; then
    kf="$(envval "$2")"
    [[ -n "$kf" && -f "$kf" ]] || die "$1 needs $2 (a PEM file) in $ENV_FILE"
    key="$(cat "$kf")"
  fi
  [[ "$key" == *"PRIVATE KEY-----"* ]] || die "$1 is not a PEM private key"
  [[ "$key" != *ENCRYPTED* ]] || die "$1 is encrypted; the server needs an unencrypted PKCS#8 key"
  printf '%s' "$key"
}

add DEFAULT_AGENT_FQN "$(envval DEFAULT_AGENT_FQN)"
[[ -n "$(val DEFAULT_AGENT_FQN)" ]] || die "DEFAULT_AGENT_FQN is empty in $ENV_FILE"
allow="$(envval AGENT_ALLOW_LIST)"; add AGENT_ALLOW_LIST "${allow:-[]}"
[[ "$(val AGENT_ALLOW_LIST)" == \[*\] ]] || die "AGENT_ALLOW_LIST must be a JSON array, e.g. [\"DB.SCHEMA.AGENT\"]"
add ALLOWED_ORIGINS "$(envval ALLOWED_ORIGIN)"
[[ -n "$(val ALLOWED_ORIGINS)" ]] || warn "ALLOWED_ORIGIN is empty: set the Forge Custom UI origin after forge install, then re-run with --restart"
add JIRA_SHARED_SECRET "$(envval JIRA_SHARED_SECRET)"
ss="$(val JIRA_SHARED_SECRET)"
(( ${#ss} >= 32 )) || die "JIRA_SHARED_SECRET must be at least 32 characters in every mode (set-edge-secrets.sh generates it)"
unset ss
if [[ "$MODE" == pat ]]; then
  add SNOWFLAKE_PAT "$(envval SNOWFLAKE_PAT)"
  [[ -n "$(val SNOWFLAKE_PAT)" ]] || die "pat mode needs SNOWFLAKE_PAT in $ENV_FILE"
else
  [[ -z "$(envval SNOWFLAKE_PAT)" ]] || warn "SNOWFLAKE_PAT is set but JIRA_AUTH_MODE=$MODE; writing it empty"
  add SNOWFLAKE_PAT ""
fi
if [[ "$MODE" == keypair-service ]]; then
  [[ -n "$(envval SNOWFLAKE_USER)" ]] || die "keypair-service needs SNOWFLAKE_USER in $ENV_FILE"
  # Assigned first: a die inside $(...) must stop the script, which it does only from a plain assignment.
  pem="$(read_pem SNOWFLAKE_PRIVATE_KEY SNOWFLAKE_PRIVATE_KEY_FILE)"
  add SNOWFLAKE_PRIVATE_KEY "$pem"
else
  add SNOWFLAKE_PRIVATE_KEY ""
fi
if [[ "$PORTAL" == keypair-service ]]; then
  [[ -n "$(envval JIRA_PORTAL_SNOWFLAKE_USER)" ]] || die "JIRA_PORTAL_AUTH_MODE=keypair-service needs JIRA_PORTAL_SNOWFLAKE_USER"
  [[ -n "$(envval JIRA_PORTAL_AGENT_FQN)" ]] || die "JIRA_PORTAL_AUTH_MODE=keypair-service needs JIRA_PORTAL_AGENT_FQN"
  pem="$(read_pem JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY_FILE)"
  add JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY "$pem"
else
  add JIRA_PORTAL_SNOWFLAKE_PRIVATE_KEY ""
fi

unset pem
# Dollar-quoted literal: no quote or backslash processing, so PEM keys and JSON pass through unchanged.
for i in "${!KEYS[@]}"; do
  [[ "${VALS[$i]}" != *'$$'* ]] || die "${KEYS[$i]} contains \$\$, which cannot be written as a secret literal"
done
sql_str() { printf '$$%s$$' "$1"; }

step "Secrets in $DB.$SECRET_SCHEMA ($MODE, portal $PORTAL)"
for i in "${!KEYS[@]}"; do
  if [[ -z "${VALS[$i]}" ]]; then printf '  empty %s\n' "${KEYS[$i]}"; else printf '  set   %s\n' "${KEYS[$i]}"; fi
done
if [[ "$APPLY" == 0 ]]; then
  info "dry run; re-run with --apply to write (add --restart to restart $SERVICE)"
  exit 0
fi

SQL="$(mktemp -t agents_jira_secrets.XXXXXX.sql)"
trap 'rm -f "$SQL"' EXIT
chmod 600 "$SQL"
{
  echo "USE ROLE ACCOUNTADMIN;"
  if [[ "$SECRET_SCHEMA" != CONFIG ]]; then
    echo "CREATE SCHEMA IF NOT EXISTS $DB.$SECRET_SCHEMA;"
    echo "GRANT USAGE ON SCHEMA $DB.$SECRET_SCHEMA TO ROLE SYSADMIN;"
  fi
  for i in "${!KEYS[@]}"; do
    obj="$DB.$SECRET_SCHEMA.${KEYS[$i]}"
    echo "CREATE SECRET IF NOT EXISTS $obj TYPE = GENERIC_STRING SECRET_STRING = '';"
    echo "ALTER SECRET $obj SET SECRET_STRING = $(sql_str "${VALS[$i]}");"
    echo "GRANT READ ON SECRET $obj TO ROLE SYSADMIN;"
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
