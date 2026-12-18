#!/usr/bin/env bash
# Remove the Jira install and its e2e projects. Default command is plan: read-only, lists every object as exists/missing.
#   bash apps/jira/scripts/teardown.sh [plan|down] [--yes] [--verify] [--keep-projects] [--keep-forge]
#                                     [--keep-worker] [--keep-snowflake] [-c <conn>]
#   --verify  plan only: exit 1 when any object still exists (`down` runs it at the end)
#
# Objects, in drop order:
#   1. e2e Jira projects: keys starting SFAGT or SFJSM on JIRA_E2E_SITE, which must be a sandbox site. Moved to the Jira
#      trash (enableUndo, restorable for 60 days). Every other key, and SAM1 and SMS by name, is refused.
#   2. the Forge installation on JIRA_E2E_SITE (forge uninstall, FORGE_ENVIRONMENT; needs a rendered forge/manifest.yml)
#   3. Worker agents-embed-jira (EDGE_WORKER_NAME)
#   4. service AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA, pool AGENTS_JIRA_APP_POOL, EAI AGENTS_JIRA_EAI, integration
#      JIRA_EDGE_OAUTH, database AGENTS_JIRA_APP_DB (secrets, state table, image repo), users AGENTS_JIRA_SVC and
#      AGENTS_JIRA_PORTAL_SVC, roles AGENTS_JIRA_USER and AGENTS_JIRA_PORTAL
# `down` needs --yes and checks the Snowflake account first. Every step is idempotent; a failed step is reported, the
# rest still run, and the script exits non-zero at the end. Left in place: the Forge app registration, the Jira site,
# AGENTS_JIRA_INGRESS_POLICY. The site keys come from apps/jira/.env.test (E2E_ENV_FILE), the rest from apps/jira/.env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# shellcheck source=../../../scripts/lib/env.sh
source "$ROOT/scripts/lib/env.sh"
# shellcheck source=../../../scripts/lib/log.sh
source "$ROOT/scripts/lib/log.sh"
# shellcheck source=../../../scripts/lib/snow.sh
source "$ROOT/scripts/lib/snow.sh"
# shellcheck source=../../../scripts/lib/guard.sh
source "$ROOT/scripts/lib/guard.sh"
# shellcheck source=lib/jira.sh
source "$ROOT/apps/jira/scripts/lib/jira.sh"
# shellcheck source=lib/names.sh
source "$ROOT/apps/jira/scripts/lib/names.sh"

CMD="plan"; YES=0; VERIFY=0; CONN=""
DO_PROJECTS=1; DO_FORGE=1; DO_WORKER=1; DO_SNOWFLAKE=1
ARGS=("$@")
while [[ $# -gt 0 ]]; do
  case "$1" in
    plan|down) CMD="$1"; shift ;;
    --yes) YES=1; shift ;;
    --verify) VERIFY=1; shift ;;
    --keep-projects) DO_PROJECTS=0; shift ;;
    --keep-forge) DO_FORGE=0; shift ;;
    --keep-worker) DO_WORKER=0; shift ;;
    --keep-snowflake) DO_SNOWFLAKE=0; shift ;;
    -c|--connection) CONN="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$CMD" != down || "$YES" == 1 ]] || die "down removes live resources; review plan, then re-run with --yes"
[[ "$VERIFY" == 0 || "$CMD" == plan ]] || die "--verify is for plan"

ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
[[ -f "$ENV_FILE" ]] || ENV_FILE=/dev/null
E2E_ENV_FILE="${E2E_ENV_FILE:-$ROOT/apps/jira/.env.test}"
FORGE_DIR="${FORGE_DIR:-$ROOT/apps/jira/forge}"
[[ -f "$E2E_ENV_FILE" ]] || E2E_ENV_FILE=/dev/null
# e2eval KEY: the e2e file first, then .env.
e2eval() { local v; v="$(ENV_FILE="$E2E_ENV_FILE" envval "$1")"; [[ -n "$v" ]] || v="$(envval "$1")"; printf '%s' "$v"; }

WORKER="$(envval EDGE_WORKER_NAME)"; WORKER="${WORKER:-$JIRA_WORKER_DEFAULT}"
[[ "$WORKER" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || die "EDGE_WORKER_NAME \"${WORKER}\" is not a valid Worker name"
FENV="$(envval FORGE_ENVIRONMENT)"; FENV="${FENV:-development}"
case "$FENV" in development|staging|production) ;; *) die "FORGE_ENVIRONMENT=$FENV (expected development, staging or production)" ;; esac

# --- the e2e sites and the keys each may delete ---
# SFAGT* projects live on the sandbox site (JIRA_E2E_SITE, host must contain "sandbox"). JSM needs JSM on the site, and a
# JSM sandbox needs JSM Premium, so SFJSM* projects may live on JIRA_E2E_JSM_SITE instead; that site may delete SFJSM* only.
SITE=""; JSM_SITE=""; AGT_PREFIX=""; JSM_PREFIX=""
if (( DO_PROJECTS || DO_FORGE )); then
  raw="$(e2eval JIRA_E2E_SITE)"
  SITE="$(site_host "$raw")"
  [[ -n "$raw" ]] || die "JIRA_E2E_SITE is unset (apps/jira/.env.test); pass --keep-projects --keep-forge to skip the site"
  [[ -n "$SITE" ]] || die "JIRA_E2E_SITE \"$raw\" is not a <site>.atlassian.net host"
  [[ "$SITE" == *sandbox* ]] || die "refusing $SITE: SFAGT* projects are torn down only on a sandbox site (its host must contain 'sandbox')"
  raw="$(e2eval JIRA_E2E_JSM_SITE)"
  if [[ -n "$raw" ]]; then
    JSM_SITE="$(site_host "$raw")"
    [[ -n "$JSM_SITE" ]] || die "JIRA_E2E_JSM_SITE \"$raw\" is not a <site>.atlassian.net host"
  fi
  AGT_PREFIX="$(e2eval JIRA_E2E_PROJECT_PREFIX)"; AGT_PREFIX="${AGT_PREFIX:-SFAGT}"
  JSM_PREFIX="$(e2eval JIRA_E2E_JSM_PREFIX)"; JSM_PREFIX="${JSM_PREFIX:-SFJSM}"
  [[ "$AGT_PREFIX" == SFAGT ]] || die "JIRA_E2E_PROJECT_PREFIX=$AGT_PREFIX: teardown deletes only SFAGT* on the sandbox site"
  [[ "$JSM_PREFIX" == SFJSM ]] || die "JIRA_E2E_JSM_PREFIX=$JSM_PREFIX: teardown deletes only SFJSM* JSM projects"
fi

# deletable_key KEY PREFIXES: a key with one of PREFIXES (each in JIRA_E2E_PREFIXES), never a protected one.
deletable_key() {
  local k="$1" p
  [[ "$k" =~ ^[A-Z][A-Z0-9]{1,9}$ ]] || return 1
  for p in $JIRA_PROTECTED_PROJECTS; do [[ "$k" == "$p" ]] && return 1; done
  for p in $2; do [[ "$k" == "$p"* && " $JIRA_E2E_PREFIXES " == *" $p "* ]] && return 0; done
  return 1
}

FAILED=0
LEFT=0

# obj LABEL EXISTS_CMD... -- ACTION_DESC ACTION_CMD...
# plan: report exists/missing. down: run the action and count a failure.
obj() {
  local label="$1"; shift
  local -a check=() act=()
  while [[ "$1" != -- ]]; do check+=("$1"); shift; done
  shift
  local desc="$1"; shift
  act=("$@")
  local state=missing
  if "${check[@]}"; then state=exists; LEFT=$((LEFT + 1)); fi
  if [[ "$CMD" == plan ]]; then
    printf '%-8s %s\n         -> %s\n' "$state" "$label" "$desc"
    return 0
  fi
  step "$label"
  if [[ "$state" == missing ]]; then info "already absent"; return 0; fi
  if "${act[@]}"; then return 0; fi
  warn "failed: $desc"
  FAILED=$((FAILED + 1))
}
unknown() { printf '%-8s %s\n         -> %s\n' unknown "$1" "$2"; [[ "$CMD" == plan ]] || { warn "skipped: $1 ($2)"; FAILED=$((FAILED + 1)); }; }

# 1: e2e projects
PAGES_ROOT="$(mktemp -d)"; trap 'rm -rf "$PAGES_ROOT"' EXIT
# teardown_projects SITE PREFIXES: list, then (down) trash, the deletable projects on one site.
teardown_projects() {
  local SITE="$1" PREFIXES="$2" user token out code page start p k keys pages
  user="$(e2eval JIRA_USERNAME)"; token="$(e2eval JIRA_API_TOKEN)"
  if [[ -z "$user" || -z "$token" ]]; then
    unknown "Jira projects ${PREFIXES// /*, }* on ${SITE}" "set JIRA_USERNAME and JIRA_API_TOKEN to list them"
  elif ! curl_cfg_safe "$user:$token"; then
    die "JIRA_USERNAME / JIRA_API_TOKEN contain a quote, backslash or newline"
  else
    ATL_CURL_CONFIG="user = \"${user}:${token}\""
    unset token
    pages="$(mktemp -d "$PAGES_ROOT/pages.XXXXXX")"
    keys=""
    for p in $PREFIXES; do
      start=0
      while (( start < 1000 )); do
        out="$pages/$p-$start.json"
        code="$(atl_curl -sS -o "$out" -w '%{http_code}' --max-time 20 -H 'Accept: application/json' \
          "https://${SITE}/rest/api/3/project/search?query=${p}&maxResults=50&startAt=${start}" 2>/dev/null || true)"
        [[ "$code" == 200 ]] || die "listing projects on ${SITE} failed (HTTP ${code:-000}); check JIRA_USERNAME / JIRA_API_TOKEN"
        page="$(python3 - "$out" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(' '.join(v.get('key', '') for v in d.get('values') or []))
print('last' if d.get('isLast', True) else 'more')
PY
)"
        for k in ${page%$'\n'*}; do
          deletable_key "$k" "$PREFIXES" && [[ " $keys " != *" $k "* ]] && keys="${keys:+$keys }$k"
        done
        [[ "${page##*$'\n'}" == more ]] || break
        start=$((start + 50))
      done
    done
    project_exists() {
      local c
      c="$(atl_curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "https://${SITE}/rest/api/3/project/$1" 2>/dev/null || true)"
      [[ "$c" == 200 ]]
    }
    delete_project() {
      local c
      deletable_key "$1" "$PREFIXES" || { warn "refusing to delete project $1"; return 1; }
      c="$(atl_curl -sS -o /dev/null -w '%{http_code}' --max-time 60 -X DELETE \
        "https://${SITE}/rest/api/3/project/$1?enableUndo=true" 2>/dev/null || true)"
      [[ "$c" == 204 || "$c" == 202 ]] || { warn "DELETE project $1 returned HTTP ${c:-000}"; return 1; }
    }
    [[ -n "$keys" ]] || info "no ${PREFIXES// /*, }* projects on ${SITE}"
    for k in $keys; do
      obj "Jira project ${k} on ${SITE}" project_exists "$k" -- "DELETE /rest/api/3/project/${k}?enableUndo=true (trash)" delete_project "$k"
    done
  fi
}
if (( DO_PROJECTS )); then
  teardown_projects "$SITE" "$AGT_PREFIX $JSM_PREFIX"
  [[ -z "$JSM_SITE" || "$JSM_SITE" == "$SITE" ]] || teardown_projects "$JSM_SITE" "$JSM_PREFIX"
fi

# 2: Forge installation
if (( DO_FORGE )); then
  if ! command -v forge >/dev/null; then
    unknown "Forge installation on ${SITE} (${FENV})" "forge CLI not found (npm install -g @forge/cli)"
  elif [[ ! -f "$FORGE_DIR/manifest.yml" ]]; then
    unknown "Forge installation on ${SITE} (${FENV})" "render forge/manifest.yml first: deploy-forge.sh --no-build --no-lint"
  else
    user="$(envval JIRA_USERNAME)"; token="$(envval JIRA_API_TOKEN)"
    [[ -n "${FORGE_EMAIL:-}" || -z "$user" || -z "$token" ]] || export FORGE_EMAIL="$user" FORGE_API_TOKEN="$token"
    unset token
    forge_installed() { (cd "$FORGE_DIR" && forge install list 2>/dev/null) | grep -i -- "$SITE" | grep -qi -- "$FENV"; }
    forge_uninstall() { (cd "$FORGE_DIR" && forge uninstall --site "$SITE" --product jira -e "$FENV" --non-interactive); }
    obj "Forge installation on ${SITE} (${FENV})" forge_installed -- \
      "forge uninstall --site ${SITE} --product jira -e ${FENV}" forge_uninstall
  fi
fi

# 3: Worker
if (( DO_WORKER )); then
  worker_here() { (cd "$ROOT/packages/jira-edge" && npx wrangler deployments list --name "$WORKER" >/dev/null 2>&1); }
  obj "worker ${WORKER}" worker_here -- "wrangler delete --name ${WORKER}" \
    bash -c 'cd "$1/packages/jira-edge" && npx wrangler delete --name "$2" --force' _ "$ROOT" "$WORKER"
fi

# 4: Snowflake
if (( DO_SNOWFLAKE )); then
  require_account_match "$(envval SNOWFLAKE_ACCOUNT)"
  # sql_exists SHOW_SQL NAME — true when the SHOW output mentions NAME.
  sql_exists() { snow_sql --format json -q "$1" 2>/dev/null | grep -qi -- "\"$2\""; }
  drop_sql() { snow_sql -q "$1" >/dev/null; }
  svc="${JIRA_SERVICE##*.}"
  obj "service ${JIRA_SERVICE}" sql_exists "SHOW SERVICES LIKE '${svc}' IN SCHEMA ${JIRA_DB}.PUBLIC" "$svc" -- \
    "DROP SERVICE IF EXISTS ${JIRA_SERVICE}" drop_sql "DROP SERVICE IF EXISTS ${JIRA_SERVICE}"
  obj "compute pool ${JIRA_POOL}" sql_exists "SHOW COMPUTE POOLS LIKE '${JIRA_POOL}'" "$JIRA_POOL" -- \
    "DROP COMPUTE POOL IF EXISTS ${JIRA_POOL}" drop_sql "DROP COMPUTE POOL IF EXISTS ${JIRA_POOL}"
  obj "integration ${JIRA_EAI}" sql_exists "SHOW EXTERNAL ACCESS INTEGRATIONS LIKE '${JIRA_EAI}'" "$JIRA_EAI" -- \
    "DROP INTEGRATION IF EXISTS ${JIRA_EAI}" drop_sql "DROP INTEGRATION IF EXISTS ${JIRA_EAI}"
  obj "integration ${JIRA_OAUTH_INT}" sql_exists "SHOW SECURITY INTEGRATIONS LIKE '${JIRA_OAUTH_INT}'" "$JIRA_OAUTH_INT" -- \
    "DROP SECURITY INTEGRATION IF EXISTS ${JIRA_OAUTH_INT}" drop_sql "DROP SECURITY INTEGRATION IF EXISTS ${JIRA_OAUTH_INT}"
  obj "database ${JIRA_DB}" sql_exists "SHOW DATABASES LIKE '${JIRA_DB}'" "$JIRA_DB" -- \
    "DROP DATABASE IF EXISTS ${JIRA_DB}" drop_sql "DROP DATABASE IF EXISTS ${JIRA_DB}"
  for u in "$JIRA_SVC_USER" "$JIRA_PORTAL_USER"; do
    obj "user ${u}" sql_exists "SHOW USERS LIKE '${u}'" "$u" -- "DROP USER IF EXISTS ${u}" drop_sql "DROP USER IF EXISTS ${u}"
  done
  for r in "$JIRA_USER_ROLE" "$JIRA_PORTAL_ROLE"; do
    obj "role ${r}" sql_exists "SHOW ROLES LIKE '${r}'" "$r" -- "DROP ROLE IF EXISTS ${r}" drop_sql "DROP ROLE IF EXISTS ${r}"
  done
fi

if [[ "$CMD" == plan ]]; then
  info "${LEFT} object(s) exist"
  [[ "$VERIFY" == 0 || "$LEFT" == 0 ]] || die "teardown incomplete: ${LEFT} object(s) still exist"
  exit 0
fi
[[ "$FAILED" == 0 ]] || die "${FAILED} teardown step(s) failed; fix and re-run (steps are idempotent)"
step "Verify"
verify=()
for a in ${ARGS[@]+"${ARGS[@]}"}; do [[ "$a" == down || "$a" == --yes ]] || verify+=("$a"); done
bash "$0" plan --verify ${verify[@]+"${verify[@]}"}
info "Left in place: the Forge app registration, ${JIRA_INGRESS_POLICY}, and every project outside ${JIRA_E2E_PREFIXES// /*, }*."
