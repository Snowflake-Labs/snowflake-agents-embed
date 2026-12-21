#!/usr/bin/env bash
# snowflake-oauth only: render create-oauth-integration.sql with the edge host from EDGE_PUBLIC_URL and attach a
# network policy to AGENTS_SLACK_OAUTH. Dry run (prints the SQL) unless --apply. CREATE ... IF NOT EXISTS never
# changes an existing integration; the network-policy ALTER runs only with --apply.
#   bash apps/slack/scripts/create-oauth-integration.sh [-c <conn>] [--network-policy NAME] [--apply]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
SQL_TEMPLATE="$ROOT/apps/slack/scripts/create-oauth-integration.sql"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$ROOT/scripts/lib/preflight.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
CONN=""; APPLY=0; POLICY="AGENTS_SLACK_INGRESS_POLICY"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --network-policy) POLICY="${2:?--network-policy needs a name}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy apps/slack/.env.example)"
[[ "$POLICY" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "network policy \"$POLICY\" is not a plain identifier"
mode="$(envval SLACK_AUTH_MODE)"; mode="${mode:-snowflake-oauth}"
[[ "$mode" == snowflake-oauth ]] || warn "SLACK_AUTH_MODE=$mode; AGENTS_SLACK_OAUTH is only used by snowflake-oauth"
EDGE="$(envval EDGE_PUBLIC_URL)"; EDGE="${EDGE%/}"
[[ "$EDGE" =~ ^https://[^/]+$ ]] || die "EDGE_PUBLIC_URL must be a bare https origin (got '${EDGE}')"
HOST="${EDGE#https://}"
reject_pages_dev_host "$HOST"
[[ "$HOST" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "edge host \"$HOST\" has unexpected characters"

SQL_FILE="$(mktemp "${TMPDIR:-/tmp}/slack-oauth.XXXXXX")"
trap 'rm -f "$SQL_FILE"' EXIT
sed "s/REPLACE_WITH_EDGE_HOST/${HOST}/g" "$SQL_TEMPLATE" > "$SQL_FILE"
printf '\nALTER SECURITY INTEGRATION AGENTS_SLACK_OAUTH SET NETWORK_POLICY = %s;\n' "$POLICY" >> "$SQL_FILE"
grep -q REPLACE_WITH_ "$SQL_FILE" && die "unrendered placeholder left in the SQL"

if (( APPLY == 0 )); then
  step "Dry run. SQL that --apply would run:"
  grep -vE '^[[:space:]]*(--|$)' "$SQL_FILE" | sed 's/^/  /'
  info "The network policy $POLICY must exist first (set-svc-network-policy.sh --apply)."
  exit 0
fi
command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
step "Creating AGENTS_SLACK_OAUTH (redirect https://${HOST}/link/callback)"
snow_sql -f "$SQL_FILE" >/dev/null
info "Read the client id and secret (keep them out of logs) and set SNOWFLAKE_OAUTH_CLIENT_ID / _SECRET in .env:"
info "  snow sql --format json -q \"SELECT SYSTEM\\\$SHOW_OAUTH_CLIENT_SECRETS('AGENTS_SLACK_OAUTH')\""
echo "ok"
