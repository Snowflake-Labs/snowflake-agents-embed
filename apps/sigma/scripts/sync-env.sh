#!/usr/bin/env bash
# Map the repo-root .env into apps/sigma/.env (install keys) and apps/sigma/.env.test (e2e keys).
#   sync-env.sh            fill keys that are absent or empty in the target files
#   sync-env.sh --force    also overwrite keys that already have a value
#   sync-env.sh --refresh=K1,K2  overwrite only these keys (after rotating one in the root .env); a kept key that
#                          differs from the root .env is reported as drift (name only)
#   sync-env.sh --check    write nothing; list target keys still unset (names only)
#   sync-env.sh --from P   read the source env from P (default ${ROOT_ENV:-<repo>/.env})
# Never prints values. Targets are written with env_set (mktemp + mv, mode 0600). The only write to the
# root .env is adding a generated SIGMA_SHARED_SECRET when it is absent (not with --check).
# SNOWFLAKE_USER is the Sigma service user: the root .env's SNOWFLAKE_USER is used only when it is an
# AGENTS_SIGMA_* user (SIGMA_SNOWFLAKE_USER wins); otherwise AGENTS_SIGMA_SVC.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ROOT_ENV="${ROOT_ENV:-${REPO_ROOT}/.env}"
# SYNC_APP_DIR: tests only (writes .env and .env.test there instead).
APP_DIR="${SYNC_APP_DIR:-${REPO_ROOT}/apps/sigma}"
# shellcheck source=lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
# shellcheck source=lib/env-write.sh
source "${REPO_ROOT}/scripts/lib/env-write.sh"

FORCE=0; CHECK=0; REFRESH=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --check) CHECK=1; shift ;;
    --refresh=*) REFRESH=",${1#--refresh=},"; shift ;;
    --from) [[ $# -ge 2 ]] || { echo "--from needs a path" >&2; exit 2; }; ROOT_ENV="$2"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -f "$ROOT_ENV" ]] || { echo "no $ROOT_ENV" >&2; exit 1; }

rootval() { ENV_FILE="$ROOT_ENV" envval "$1"; }

# Duplicate keys make envval pick the first silently.
dups="$(grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=' "$ROOT_ENV" | tr -d ' \t=' | sort | uniq -d | tr '\n' ' ')"
[[ -n "$dups" ]] && echo "warn  root .env has duplicate keys (first wins): $dups" >&2
spaced="$(grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]+=' "$ROOT_ENV" | tr -d ' \t=' | tr '\n' ' ' || true)"
[[ -n "$spaced" ]] && echo "warn  root .env has whitespace before '=' (dotenv parsers may skip): $spaced" >&2

# SIGMA_SHARED_SECRET: generated once, appended to the root file, then mapped like any other key.
if [[ -z "$(rootval SIGMA_SHARED_SECRET)" && "$CHECK" -eq 0 ]]; then
  ENV_SET_VAL="$(openssl rand -base64 48 | tr -d '\n/+=')" env_set "$ROOT_ENV" SIGMA_SHARED_SECRET \
    || { echo "could not write SIGMA_SHARED_SECRET to $ROOT_ENV" >&2; exit 1; }
  echo "added SIGMA_SHARED_SECRET to root .env"
fi

# Derived values.
derived_origin="https://app.sigmacomputing.com"
tenant="$(rootval AZURE_TENANT_ID)"
derived_issuer=""; [[ -n "$tenant" ]] && derived_issuer="https://login.microsoftonline.com/${tenant}/v2.0"

# The root .env is shared by every host (often SNOWFLAKE_USER=AGENTS_TEAMS_SVC): never map another host's user.
derived_user="$(rootval SIGMA_SNOWFLAKE_USER)"
if [[ -z "$derived_user" ]]; then
  root_user="$(rootval SNOWFLAKE_USER)"
  if [[ "$(printf '%s' "$root_user" | tr '[:lower:]' '[:upper:]')" == AGENTS_SIGMA_* ]]; then derived_user="$root_user"
  else
    [[ -z "$root_user" ]] || echo "info  root SNOWFLAKE_USER is not an AGENTS_SIGMA_* user; using AGENTS_SIGMA_SVC" >&2
    derived_user="AGENTS_SIGMA_SVC"
  fi
fi

# value_for SRC: a root key, or @name for a derived value.
value_for() {
  case "$1" in
    @origin) printf '%s' "$derived_origin" ;;
    @issuer) printf '%s' "${derived_issuer}" ;;
    @svc_user) printf '%s' "${derived_user}" ;;
    *) rootval "$1" ;;
  esac
}

# DEST:SRC pairs. SRC defaults to DEST.
APP_KEYS=(
  SNOWFLAKE_ACCOUNT DEFAULT_AGENT_FQN ALLOWED_ORIGIN:@origin SIGMA_SHARED_SECRET SIGMA_EDGE_URL
  SNOWFLAKE_USER:@svc_user SNOWFLAKE_PAT SPCS_PAT SNOWFLAKE_KEYPAIR_USER SNOWFLAKE_PRIVATE_KEY_FILE
  OAUTH_CLIENT_ID:SIGMA_OAUTH_CLIENT_ID OAUTH_REDIRECT_URI:SIGMA_OAUTH_REDIRECT_URI
  EXTERNAL_OAUTH_ISSUER:@issuer EXTERNAL_OAUTH_CLIENT_ID EXTERNAL_OAUTH_CLIENT_SECRET
  EXTERNAL_OAUTH_AUDIENCE EXTERNAL_OAUTH_SCOPE
  E2E_NOGRANT_PASSWORD E2E_BLOCKED_PASSWORD E2E_RUNNER_IP
)
# The keys apps/sigma/.env.test.example lists. The negative-principal passwords and E2E_RUNNER_IP go in
# apps/sigma/.env (APP_KEYS), where e2e-stack.sh reads them.
TEST_KEYS=(
  SIGMA_WORKBOOK_URL SIGMA_ORG_URL SIGMA_EDGE_URL SIGMA_E2E_DATE_CONTROL SIGMA_E2E_NUMBER_CONTROL
  SNOWFLAKE_ACCOUNT_URL
  E2E_JUDGE_MODEL E2E_JUDGE_MIN E2E_JUDGE_ROLE E2E_JUDGE_WAREHOUSE
)
# Optional keys are reported but do not fail --check.
OPTIONAL=" E2E_JUDGE_MIN SIGMA_ORG_URL SNOWFLAKE_ACCOUNT_URL SIGMA_E2E_DATE_CONTROL SIGMA_E2E_NUMBER_CONTROL "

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
    if [[ -n "$have" && "$FORCE" -eq 0 && "$REFRESH" != *",$dest,"* ]]; then
      kept=$((kept+1))
      # A rotated root value is not copied over a kept one: name it, so a stale credential is not a mystery 401.
      val="$(value_for "$src" || true)"
      [[ -z "$val" || "$val" == "$have" ]] || echo "  drift $dest (kept; root ${src#@} differs. Expected for values this host's scripts write; if you rotated it in the root .env: --refresh=$dest)"
      continue
    fi
    val="$(value_for "$src" || true)"
    if [[ -z "$val" ]]; then
      if [[ -z "$have" ]]; then
        if [[ "$dest" == SIGMA_SHARED_SECRET && "$CHECK" -eq 1 ]]; then echo "  auto  $dest (generated on the next run without --check)"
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

sync_file "${APP_DIR}/.env" "${APP_KEYS[@]}"
sync_file "${APP_DIR}/.env.test" "${TEST_KEYS[@]}"

if (( MISSING )); then
  echo "$MISSING required key(s) missing. Add them to the root .env, then re-run." >&2
  [[ "$CHECK" -eq 1 ]] && exit 1
fi
exit 0
