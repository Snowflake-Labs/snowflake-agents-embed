#!/usr/bin/env bash
# Map the repo-root .env into apps/jira/.env (install keys) and apps/jira/.env.test (e2e keys).
#   sync-env.sh            fill keys that are absent or empty in the target files
#   sync-env.sh --force    also overwrite keys that already have a value
#   sync-env.sh --check    write nothing; list target keys still unset (names only)
#   sync-env.sh --from P   read the source env from P (default ${ROOT_ENV:-<repo>/.env})
# Every JIRA_* key of the root file is copied to apps/jira/.env; JIRA_SITE_URL is derived from JIRA_INSTANCE.
# Never prints values and never writes the root file. Targets are written via mktemp + mv with mode 0600.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ROOT_ENV="${ROOT_ENV:-${REPO_ROOT}/.env}"
APP_DIR="${APP_DIR:-${REPO_ROOT}/apps/jira}"
# shellcheck source=../../../scripts/lib/env.sh
source "${REPO_ROOT}/scripts/lib/env.sh"
# shellcheck source=lib/jira.sh
source "${REPO_ROOT}/apps/jira/scripts/lib/jira.sh"
# shellcheck source=../../../scripts/lib/env-write.sh
source "${REPO_ROOT}/scripts/lib/env-write.sh"

FORCE=0; CHECK=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --check) CHECK=1; shift ;;
    --from) [[ $# -ge 2 ]] || { echo "--from needs a path" >&2; exit 2; }; ROOT_ENV="$2"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -f "$ROOT_ENV" ]] || { echo "no $ROOT_ENV" >&2; exit 1; }
rootval() { ENV_FILE="$ROOT_ENV" envval "$1"; }

# Duplicate keys make envval pick the first silently.
dups="$(grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=' "$ROOT_ENV" | tr -d ' \t=' | sort | uniq -d | tr '\n' ' ' || true)"
[[ -n "$dups" ]] && echo "warn  root .env has duplicate keys (first wins): $dups" >&2

# Derived: JIRA_SITE_URL is the https origin of JIRA_INSTANCE (a URL or a bare host).
site="$(site_host "$(rootval JIRA_INSTANCE)")"
derived_site=""; [[ -z "$site" ]] || derived_site="https://${site}"
[[ -n "$site" || -z "$(rootval JIRA_INSTANCE)" ]] || echo "warn  root JIRA_INSTANCE is not an <site>.atlassian.net URL; JIRA_SITE_URL not derived" >&2

value_for() {
  local v
  case "$1" in
    @site) printf '%s' "$derived_site" ;;
    # The e2e prefixes default to the only ones teardown.sh accepts.
    @prefix) v="$(rootval JIRA_E2E_PROJECT_PREFIX)"; printf '%s' "${v:-SFAGT}" ;;
    @jsm) v="$(rootval JIRA_E2E_JSM_PREFIX)"; printf '%s' "${v:-SFJSM}" ;;
    *) rootval "$1" ;;
  esac
}

# DEST:SRC pairs. SRC defaults to DEST. Every root JIRA_* key, then the derived site.
ROOT_JIRA_KEYS=()
while IFS= read -r k; do [[ -n "$k" ]] && ROOT_JIRA_KEYS+=("$k"); done < <(
  grep -oE '^[[:space:]]*JIRA_[A-Z0-9_]*[[:space:]]*=' "$ROOT_ENV" | tr -d ' \t=' | sort -u || true)
APP_KEYS=(${ROOT_JIRA_KEYS[@]+"${ROOT_JIRA_KEYS[@]}"} JIRA_SITE_URL:@site)
# The keys apps/jira/.env.test.example lists that the root file can supply.
TEST_KEYS=(JIRA_INSTANCE JIRA_USERNAME JIRA_API_TOKEN JIRA_PASSWORD JIRA_API_KEY JIRA_ORGANISATION_ID
  JIRA_E2E_SITE JIRA_E2E_PROJECT_PREFIX:@prefix JIRA_E2E_JSM_PREFIX:@jsm JIRA_FORGE_APP_ARI EDGE_PUBLIC_URL DEFAULT_AGENT_FQN)
# Optional keys are reported but do not fail --check.
OPTIONAL=" JIRA_PASSWORD JIRA_E2E_SITE JIRA_E2E_PROJECT_PREFIX JIRA_E2E_JSM_PREFIX JIRA_FORGE_APP_ARI EDGE_PUBLIC_URL DEFAULT_AGENT_FQN JIRA_SITE_URL "

MISSING=0
TMP_FILE=""
trap '[[ -n "$TMP_FILE" ]] && rm -f "$TMP_FILE"' EXIT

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
    if [[ -n "$have" && "$FORCE" -eq 0 ]]; then kept=$((kept+1)); continue; fi
    val="$(value_for "$src" || true)"
    if [[ -z "$val" ]]; then
      if [[ -z "$have" ]]; then
        if [[ "$OPTIONAL" == *" $dest "* ]]; then echo "  skip  $dest (optional; root ${src#@} unset)"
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
