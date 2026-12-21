#!/usr/bin/env bash
# Map the repo-root .env into apps/slack/.env (install keys).
#   sync-env.sh            fill keys that are absent or empty in apps/slack/.env
#   sync-env.sh --force    also overwrite keys that already have a value
#   sync-env.sh --refresh=K1,K2  overwrite only these keys (after rotating one in the root .env); a kept key that
#                          differs from the root .env is reported as drift (name only)
#   sync-env.sh --check    write nothing; list keys still unset (names only)
# Never prints values. Every write goes through env_set (scripts/lib/env-write.sh: mktemp + mv, mode 0600). The only
# write to the root .env is a generated SLACK_SHARED_SECRET when it is absent (not with --check).
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ROOT_ENV="${ROOT_ENV:-${REPO_ROOT}/.env}"
APP_DIR="${REPO_ROOT}/apps/slack"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "${REPO_ROOT}/scripts/lib/env-write.sh"

FORCE=0; CHECK=0; REFRESH=""
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --check) CHECK=1 ;;
    --refresh=*) REFRESH=",${arg#--refresh=}," ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

[[ -f "$ROOT_ENV" ]] || { echo "no $ROOT_ENV" >&2; exit 1; }

rootval() { ENV_FILE="$ROOT_ENV" envval "$1"; }

# Duplicate keys make envval pick the first silently.
dups="$(grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=' "$ROOT_ENV" | tr -d ' \t=' | sort | uniq -d | tr '\n' ' ')"
[[ -n "$dups" ]] && echo "warn  root .env has duplicate keys (first wins): $dups" >&2
spaced="$(grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]+=' "$ROOT_ENV" | tr -d ' \t=' | tr '\n' ' ' || true)"
[[ -n "$spaced" ]] && echo "warn  root .env has whitespace before '=' (dotenv parsers may skip): $spaced" >&2

# SLACK_SHARED_SECRET: generated once, saved to the root file (env_set), then mapped like any other key.
if [[ -z "$(rootval SLACK_SHARED_SECRET)" && "$CHECK" -eq 0 ]]; then
  ENV_SET_VAL="$(openssl rand -base64 48 | tr -d '\n/+=')" env_set "$ROOT_ENV" SLACK_SHARED_SECRET
  echo "added SLACK_SHARED_SECRET to root .env"
fi

# Derived values: ALLOWED_ORIGIN defaults to the edge origin.
edge_url="$(rootval SLACK_EDGE_PUBLIC_URL)"; [[ -n "$edge_url" ]] || edge_url="$(rootval EDGE_PUBLIC_URL)"
derived_origin="$(printf '%s' "$edge_url" | sed -E 's#^(https://[^/]+).*#\1#')"
[[ "$derived_origin" == https://* ]] || derived_origin=""

# value_for SRC: a root key, or @name for a derived value.
value_for() {
  case "$1" in
    @origin) printf '%s' "$derived_origin" ;;
    *) rootval "$1" ;;
  esac
}

# DEST:SRC pairs. SRC defaults to DEST.
APP_KEYS=(
  SNOWFLAKE_ACCOUNT DEFAULT_AGENT_FQN SLACK_QUERY_WAREHOUSE NETWORK_MODE SLACK_AUTH_MODE
  EDGE_PUBLIC_URL:@origin ALLOWED_ORIGIN:@origin SPCS_BASE:SLACK_SPCS_BASE SPCS_PAT:SLACK_SPCS_PAT
  SLACK_KV_NAMESPACE_ID SLACK_SIGNING_SECRET SLACK_BOT_TOKEN SLACK_BOT_USER_ID SLACK_TEAM_ID
  SLACK_CLIENT_ID SLACK_CLIENT_SECRET SLACK_CONFIG_TOKEN SLACK_CONFIG_REFRESH_TOKEN SLACK_APP_ID SLACK_SHARED_SECRET
  SNOWFLAKE_ACCOUNT_URL SNOWFLAKE_OAUTH_CLIENT_ID:SLACK_SNOWFLAKE_OAUTH_CLIENT_ID
  SNOWFLAKE_OAUTH_CLIENT_SECRET:SLACK_SNOWFLAKE_OAUTH_CLIENT_SECRET
  EXTERNAL_OAUTH_TENANT_ID:AZURE_TENANT_ID EXTERNAL_OAUTH_CLIENT_ID EXTERNAL_OAUTH_CLIENT_SECRET EXTERNAL_OAUTH_SCOPE
  SNOWFLAKE_PAT SPCS_VPC_SERVICE_ID
)
# Keys this host's scripts rotate in the app .env; --force leaves them (see sync_file).
SCRIPT_ROTATED="SLACK_CONFIG_TOKEN SLACK_CONFIG_REFRESH_TOKEN"
# Optional keys are reported but do not fail --check.
OPTIONAL=" NETWORK_MODE SLACK_AUTH_MODE SLACK_BOT_USER_ID SLACK_CONFIG_TOKEN SLACK_CONFIG_REFRESH_TOKEN SLACK_APP_ID SPCS_VPC_SERVICE_ID SNOWFLAKE_PAT SNOWFLAKE_ACCOUNT_URL SNOWFLAKE_OAUTH_CLIENT_ID SNOWFLAKE_OAUTH_CLIENT_SECRET EXTERNAL_OAUTH_TENANT_ID EXTERNAL_OAUTH_CLIENT_ID EXTERNAL_OAUTH_CLIENT_SECRET EXTERNAL_OAUTH_SCOPE SLACK_CLIENT_ID SLACK_CLIENT_SECRET SPCS_BASE SPCS_PAT SLACK_KV_NAMESPACE_ID "

MISSING=0

sync_file() {
  local file="$1"; shift
  local label; label="${file#"$REPO_ROOT"/}"
  if [[ "$CHECK" -eq 0 && ! -f "$file" ]]; then
    ( umask 077; : > "$file" )
  fi
  local filled=0 kept=0 entry dest src val have
  echo "$label"
  for entry in "$@"; do
    dest="${entry%%:*}"; src="${entry#*:}"; [[ "$entry" == *:* ]] || src="$dest"
    have=""; [[ -f "$file" ]] && have="$(ENV_FILE="$file" envval "$dest")"
    # create-app.sh rotates the single-use config token pair into the app .env, so the root copy is spent: --force
    # never copies it back (an explicit --refresh=KEY still does).
    local force_this="$FORCE"
    [[ " $SCRIPT_ROTATED " != *" $dest "* ]] || force_this=0
    if [[ -n "$have" && "$force_this" -eq 0 && "$REFRESH" != *",$dest,"* ]]; then
      kept=$((kept+1))
      # A rotated root value is not copied over a kept one: name it, so a stale credential is not a mystery 401.
      val="$(value_for "$src" || true)"
      [[ -z "$val" || "$val" == "$have" ]] || echo "  drift $dest (kept; root ${src#@} differs. Expected for values this host's scripts write; if you rotated it in the root .env: --refresh=$dest)"
      continue
    fi
    val="$(value_for "$src" || true)"
    if [[ -z "$val" ]]; then
      if [[ -z "$have" ]]; then
        if [[ "$dest" == SLACK_SHARED_SECRET && "$CHECK" -eq 1 ]]; then echo "  auto  $dest (generated on the next run without --check)"
        elif [[ "$OPTIONAL" == *" $dest "* ]]; then echo "  skip  $dest (optional; root ${src#@} unset)"
        else echo "  MISS  $dest (set ${src#@} in root .env)"; MISSING=$((MISSING+1)); fi
      fi
      continue
    fi
    if [[ "$CHECK" -eq 1 ]]; then echo "  todo  $dest (run without --check to fill)"; continue; fi
    ENV_SET_VAL="$val" env_set "$file" "$dest"
    filled=$((filled+1))
  done
  unset val
  [[ -f "$file" ]] && chmod 600 "$file"
  echo "  $filled filled, $kept kept"
}

# ENV_FILE overrides the target (tests); scripts otherwise read only apps/slack/.env.
sync_file "${ENV_FILE:-${APP_DIR}/.env}" "${APP_KEYS[@]}"

if (( MISSING )); then
  echo "$MISSING required key(s) missing. Add them to the root .env, then re-run." >&2
  [[ "$CHECK" -eq 1 ]] && exit 1
fi
exit 0
