#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# deploy-spcs.sh — rebuild & redeploy the SPCS server container (packages/server)
#
# Builds the Docker image for linux/amd64 (SPCS is x86 — an ARM/Mac build fails
# with "exec format error"), pushes it to the Snowflake image registry, and
# rolls the running service onto the new image.
#
# IMPORTANT: the AGENTS_TEAMS service pins a specific image *digest* (sha256) in
# its spec, so `ALTER SERVICE ... SUSPEND/RESUME` does NOT pick up a freshly
# pushed :latest — SPCS just re-pulls the same pinned digest. This script fetches
# the live spec, swaps in the newly-pushed digest, and reapplies it, which is
# what actually forces the new image to roll out.
#
# With NETWORK_MODE (public|hybrid|privatelink) in apps/teams/.env, the same
# rewrite also sets SNOWFLAKE_HOST_MODE (account unless SPCS_HOST_MODE=internal) and
# enableCustomCredentials to match.
#
# Usage:
#   ./scripts/deploy-spcs.sh                 # SNOWFLAKE_CONNECTION from .env, else the default snow connection
#   ./scripts/deploy-spcs.sh -c MY_CONN      # named connection from ~/.snowflake/config.toml
#   ./scripts/deploy-spcs.sh --no-build      # reuse the local image, just push + roll
#   ./scripts/deploy-spcs.sh --create        # first install: push, then CREATE SERVICE from create-dev-service.sql
#   ./scripts/deploy-spcs.sh --update-env    # overwrite SPCS_INGRESS_HOST / SPCS_BASE with the live ingress
#   ./scripts/deploy-spcs.sh --skip-validate # skip validate-env.sh (legacy installs only)
#
# --create renders create-dev-service.sql with TAB_BASE_HOST (as SYSADMIN; refuses an existing service), waits
# for READY, then writes the ingress host to SPCS_INGRESS_HOST and SPCS_BASE in apps/teams/.env when they are
# empty (a different value is left alone unless --update-env). It skips the final smoke test while the edge
# Worker does not exist yet. A plain run refuses a missing service and points at --create.
#
# Prerequisites:
#   - docker (Desktop or engine) with buildx
#   - Snowflake CLI (snow) authenticated to the account that hosts the service
#     (the default connection must be able to run SQL + `snow spcs image-registry login`)
#
# NOTE: this deploys the *server* only. Tab (frontend) changes deploy separately
# with the edge Worker:  bash apps/teams/scripts/deploy-tab.sh

set -euo pipefail

# ── Config (override via environment if the account/service ever changes) ──────
SERVICE="${SERVICE:-AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS}"
LOCAL_IMAGE="${LOCAL_IMAGE:-agents-teams-app:latest}"
READY_TIMEOUT_SECS="${READY_TIMEOUT_SECS:-180}"

# ── Colours / helpers ─────────────────────────────────────────────────────────
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/log.sh"

# ── Args ──────────────────────────────────────────────────────────────────────
CONN=""; DO_BUILD=1; VALIDATE=1; CREATE=0; UPDATE_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
    --no-build)      DO_BUILD=0; shift ;;
    --create)        CREATE=1; shift ;;
    --update-env)    UPDATE_ENV=1; shift ;;
    --skip-validate) VALIDATE=0; shift ;;
    -h|--help)       sed -n '4,39p' "$0"; exit 0 ;;
    *)               die "unknown argument: $1" ;;
  esac
done
# --create refuses an existing service, so an SPCS_BASE already in .env is a dropped service's: replace it.
(( CREATE )) && UPDATE_ENV=1

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/apps/teams/.env}"

if (( VALIDATE )); then
  step "Validating apps/teams/.env"
  VALIDATE_FOR="$( (( CREATE )) && echo spcs-create )" ENV_FILE="$ENV_FILE" \
    bash "$REPO_ROOT/apps/teams/scripts/validate-env.sh" || die "validate-env.sh failed; fix the errors above (or --skip-validate)"
fi
# snow_sql / snow_registry_login: -c, else SNOWFLAKE_CONNECTION from the .env, else the snow default connection
# (-c goes after the subcommand; snow 3.x rejects it before). CONN is exported for the smoke test.
source "$REPO_ROOT/scripts/lib/env.sh"
source "$REPO_ROOT/scripts/lib/env-write.sh"
source "$REPO_ROOT/scripts/lib/snow.sh"
export CONN

if [[ -f "$ENV_FILE" ]]; then
  # Load into this shell only; export the handful of keys child processes need
  # (never the PAT / Entra secrets).
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$ ]]; then
      printf -v "${BASH_REMATCH[1]}" '%s' "${BASH_REMATCH[2]}"
    fi
  done < "$ENV_FILE"
  export SNOWFLAKE_ACCOUNT TAB_BASE_URL NETWORK_MODE SPCS_HOST_MODE SNOWFLAKE_REGISTRY_HOST
fi
: "${SNOWFLAKE_ACCOUNT:?SNOWFLAKE_ACCOUNT is not set — see apps/teams/.env.example}"
: "${TAB_BASE_URL:?TAB_BASE_URL is not set — see apps/teams/.env.example}"
TAB_HOST="${TAB_BASE_URL#https://}"; TAB_HOST="${TAB_HOST#http://}"; TAB_HOST="${TAB_HOST%%/*}"
# shellcheck source=../../../scripts/lib/preflight.sh
source "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/lib/preflight.sh"
case "$TAB_HOST" in *.pages.dev) warn "TAB_BASE_URL is a legacy pages.dev host; deploy-tab.sh now deploys a Worker. See docs/teams/teams-install.md section 6." ;; esac
# Optional. When set, step 4 also forces SNOWFLAKE_HOST_MODE and
# capabilities.securityContext.enableCustomCredentials to match; when unset the
# live spec keeps whatever it has.
NETWORK_MODE="${NETWORK_MODE:-}"
# 'account' (default, every NETWORK_MODE) sends forwarded user tokens over SPCS egress.
# 'internal' only accepts the SPCS service token (Snowflake 395090 for user tokens), so it
# is an explicit opt-in for service-identity-only deployments.
SPCS_HOST_MODE="${SPCS_HOST_MODE:-account}"
case "$SPCS_HOST_MODE" in
  account|internal) ;;
  *) die "SPCS_HOST_MODE must be account or internal (got '$SPCS_HOST_MODE')" ;;
esac
case "$NETWORK_MODE" in
  ""|public|hybrid|privatelink) ;;
  *) die "NETWORK_MODE must be public, hybrid or privatelink (got '$NETWORK_MODE')" ;;
esac
REGISTRY_HOST="${SNOWFLAKE_REGISTRY_HOST:-${SNOWFLAKE_ACCOUNT//_/-}.registry.snowflakecomputing.com}"
REGISTRY_IMAGE="${REGISTRY_IMAGE:-${REGISTRY_HOST}/agents_teams_app_db/public/image_repo/agents-teams-app}"

command -v docker >/dev/null || die "docker not found on PATH"
command -v snow   >/dev/null || die "snow (Snowflake CLI) not found on PATH"
command -v python3 >/dev/null || die "python3 not found on PATH"

# ── 0. Service exists? (before the build, so a wrong flag costs nothing) ──────
service_exists() {
  snow_sql --format json -q "SHOW SERVICES LIKE '${SERVICE##*.}' IN SCHEMA ${SERVICE%.*}" 2>/dev/null \
    | grep -qi -- "\"${SERVICE##*.}\""
}
CREATE_SQL="$REPO_ROOT/apps/teams/scripts/create-dev-service.sql"
if (( CREATE )); then
  [[ "$SERVICE" == AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS ]] \
    || die "--create renders create-dev-service.sql, which creates AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS only (SERVICE=${SERVICE})"
  [[ "$TAB_HOST" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && "$TAB_HOST" == *.* ]] \
    || die "TAB_BASE_URL must be https://<edge host> for the service's CORS origin"
  service_exists && die "$SERVICE already exists. Drop --create to roll it onto a new image."
else
  service_exists || die "$SERVICE does not exist (or snow cannot see it). First install: deploy-spcs.sh --create"
fi

# ── 1. Build (linux/amd64) ──────────────────────────────────────────────────
if [[ "$DO_BUILD" == 1 ]]; then
  step "Building $LOCAL_IMAGE for linux/amd64"
  docker build --platform linux/amd64 -f apps/teams/Dockerfile -t "$LOCAL_IMAGE" .
else
  warn "Skipping build (--no-build); using existing $LOCAL_IMAGE"
fi

# ── 2. Registry login ─────────────────────────────────────────────────────────
step "Logging in to the Snowflake image registry"
snow_registry_login

# ── 3. Tag + push (latest + a traceable tag) ───────────────────────────────────
SHA="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
STAMP="$(date +%Y%m%d-%H%M%S)"
TRACE_TAG="deploy-${SHA}-${STAMP}"
step "Pushing $REGISTRY_IMAGE (:latest and :$TRACE_TAG)"
docker tag "$LOCAL_IMAGE" "$REGISTRY_IMAGE:latest"
docker tag "$LOCAL_IMAGE" "$REGISTRY_IMAGE:$TRACE_TAG"
docker push "$REGISTRY_IMAGE:$TRACE_TAG" >/dev/null
# Capture the digest from the :latest push (portable across docker versions).
PUSH_OUT="$(docker push "$REGISTRY_IMAGE:latest")"
echo "$PUSH_OUT" | tail -1
NEW_DIGEST="$(echo "$PUSH_OUT" | grep -oE 'sha256:[0-9a-f]{64}' | tail -1)"
[[ -n "$NEW_DIGEST" ]] || die "could not determine pushed image digest"
info "New digest: $NEW_DIGEST"

SPEC_FILE="$(mktemp -t agents_spec.XXXXXX.yml)"
ALTER_FILE="$(mktemp -t agents_alter.XXXXXX.sql)"
trap 'rm -f "$SPEC_FILE" "$ALTER_FILE"' EXIT

if (( CREATE )); then
# ── 4a. First install: CREATE SERVICE from create-dev-service.sql (SYSADMIN) ───
step "Creating $SERVICE from create-dev-service.sql (SYSADMIN, CORS origin https://${TAB_HOST})"
[[ "$SPCS_HOST_MODE" == account ]] \
  || warn "the service is created with SNOWFLAKE_HOST_MODE: account; the next deploy-spcs.sh roll applies SPCS_HOST_MODE=internal"
TAB_HOST="$TAB_HOST" python3 - "$CREATE_SQL" > "$ALTER_FILE" <<'PY' || die "could not render create-dev-service.sql"
import os, sys
sql = open(sys.argv[1]).read().replace("REPLACE_WITH_TAB_BASE_HOST", os.environ["TAB_HOST"])
if "REPLACE_WITH" in sql:
    sys.exit("create-dev-service.sql still has a REPLACE_WITH_ placeholder")
sys.stdout.write(sql)
PY
snow_sql -f "$ALTER_FILE" || die "CREATE SERVICE failed (output above)"
info "Service created from :latest (endpoint role granted to AGENTS_TEAMS_USER and AGENTS_TEAMS_SVC); the next roll pins the digest."
else
# ── 4. Fetch live spec, swap the pinned digest, reapply ────────────────────────
step "Rolling $SERVICE onto the new digest"
snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" \
  | SPEC_OUT="$SPEC_FILE" TAB_HOST="$TAB_HOST" NEW_DIGEST="$NEW_DIGEST" NETWORK_MODE="$NETWORK_MODE" SPCS_HOST_MODE="$SPCS_HOST_MODE" python3 -c "
import sys, os, re, json
d = json.load(sys.stdin)
spec = d[0]['spec']
new = os.environ['NEW_DIGEST']
if '@sha256:' in spec:
    spec = re.sub(r'@sha256:[0-9a-f]+', '@' + new, spec)   # repin to the new image
else:
    # No pinned digest yet — add one so the roll is deterministic.
    spec = re.sub(r'(image:\s*\"[^\"]+\")', r'\1\n    sha256: \"@' + new + '\"', spec, count=1)
# Keep the CORS origin in step with TAB_BASE_URL (a host change otherwise leaves the old origin live).
q = chr(34)
spec = re.sub(r'(Access-Control-Allow-Origin:\s*\[)[^\]]*(\])', lambda m: m.group(1) + q + 'https://' + os.environ['TAB_HOST'] + q + m.group(2), spec)
spec = re.sub(r'(Access-Control-Allow-Origin:[ \t]*\n[ \t]*- )[^\n]*', lambda m: m.group(1) + q + 'https://' + os.environ['TAB_HOST'] + q, spec)
spec = spec.lstrip()
if spec.startswith('---'):
    spec = spec.split('\n', 1)[1]
mode = os.environ.get('NETWORK_MODE', '')
if mode:
    host_mode = os.environ['SPCS_HOST_MODE']
    custom = 'true' if host_mode == 'internal' else 'false'
    if host_mode == 'internal' and re.search(r'^[ \t]+executeAsCaller:[ \t]*\W?true', spec, re.M):
        sys.exit('executeAsCaller is set: COMPUTE_POOL network rules do not cover caller tokens, refusing SPCS_HOST_MODE=internal')
    if re.search(r'^[ \t]+SNOWFLAKE_HOST_MODE:', spec, re.M):
        spec = re.sub(r'^([ \t]+SNOWFLAKE_HOST_MODE:).*$', r'\1 ' + host_mode, spec, count=1, flags=re.M)
    else:
        m = re.search(r'^[ \t]+env:[ \t]*\n([ \t]+)', spec, re.M)
        if not m:
            sys.exit('no env: block in the live spec, cannot set SNOWFLAKE_HOST_MODE')
        spec = spec[:m.start(1)] + m.group(1) + 'SNOWFLAKE_HOST_MODE: ' + host_mode + '\n' + spec[m.start(1):]
    if re.search(r'^capabilities:', spec, re.M):
        if not re.search(r'^[ \t]+enableCustomCredentials:', spec, re.M):
            if custom == 'true':
                sys.exit('capabilities: has no enableCustomCredentials key, edit the spec by hand')
        else:
            spec = re.sub(r'^([ \t]+enableCustomCredentials:).*$', r'\1 ' + custom, spec, count=1, flags=re.M)
    elif custom == 'true':
        spec = spec.rstrip('\n') + '\ncapabilities:\n  securityContext:\n    enableCustomCredentials: true\n'
    print('network mode:', mode, '(SNOWFLAKE_HOST_MODE=' + host_mode + ', enableCustomCredentials=' + custom + ')', file=sys.stderr)
open(os.environ['SPEC_OUT'], 'w').write(spec)
print('digest pinned in spec:', new, file=sys.stderr)
"

grep -q "@$NEW_DIGEST" "$SPEC_FILE" || die "digest swap failed — aborting before ALTER"
if grep -q "Access-Control-Allow-Origin" "$SPEC_FILE"; then
  { grep -q "Access-Control-Allow-Origin: \\[\"https://${TAB_HOST}\"\\]" "$SPEC_FILE" \
    || grep -A1 "Access-Control-Allow-Origin:" "$SPEC_FILE" | grep -q "\"https://${TAB_HOST}\""; } \
    || die "CORS origin rewrite failed for https://${TAB_HOST} — aborting before ALTER"
else
  warn "no Access-Control-Allow-Origin in the live spec; CORS origin not synced"
fi
if [[ -n "$NETWORK_MODE" ]]; then
  grep -qE "^[[:space:]]+SNOWFLAKE_HOST_MODE: ${SPCS_HOST_MODE}\$" "$SPEC_FILE" \
    || die "SNOWFLAKE_HOST_MODE rewrite failed — aborting before ALTER"
  [[ "$SPCS_HOST_MODE" == account ]] \
    || warn "SPCS_HOST_MODE=internal: Snowflake accepts only the SPCS service token on this host, so forwarded user tokens fail with 395090 (and the COMPUTE_POOL network rule must be on CORTEX_TEAMS_OAUTH or they fail with 390422)"
fi
printf 'ALTER SERVICE %s FROM SPECIFICATION $$\n%s$$;\n' "$SERVICE" "$(cat "$SPEC_FILE")" > "$ALTER_FILE"
snow_sql -f "$ALTER_FILE" || die "ALTER SERVICE failed (output above)"
info "Spec reapplied."
LIVE_SPEC="$(snow_sql --format json -q "DESCRIBE SERVICE $SERVICE" | python3 -c "import sys,json;print(json.load(sys.stdin)[0]['spec'])")" \
  || die "could not read back the live spec"
grep -q "@$NEW_DIGEST" <<<"$LIVE_SPEC" || die "live spec is not pinned to $NEW_DIGEST after ALTER"
info "Live spec pinned to $NEW_DIGEST."
fi

# ── 5. Wait for READY ──────────────────────────────────────────────────────────
step "Waiting for $SERVICE to become READY (timeout ${READY_TIMEOUT_SECS}s)"
deadline=$(( $(date +%s) + READY_TIMEOUT_SECS ))
while :; do
  status="$(snow_sql --format json -q "SELECT SYSTEM\$GET_SERVICE_STATUS('$SERVICE')" 2>/dev/null \
    | python3 -c "import sys,json;d=json.load(sys.stdin);r=json.loads(list(d[0].values())[0])[0];print(r['status'],'|',r.get('message',''),'| restarts=',r.get('restartCount'),'| start=',r.get('startTime'))" 2>/dev/null || echo "UNKNOWN")"
  echo "  $status"
  [[ "$status" == READY* ]] && break
  if (( $(date +%s) > deadline )); then die "service did not reach READY within ${READY_TIMEOUT_SECS}s"; fi
  sleep 8
done

step "Done — $SERVICE is running the new image (digest $NEW_DIGEST, tag $TRACE_TAG)"

# ── 6. Ingress URL into .env (--create, or --update-env) ──────────────────────
ENV_MISMATCH=0
# sync_env_key KEY VALUE — write VALUE when KEY is empty (or the .env.example placeholder), or with --update-env;
# a different value is reported and left alone.
sync_env_key() {
  local key="$1" want="$2" cur
  cur="$(envval "$key")"; [[ "$cur" == *'<'* ]] && cur=""
  if [[ "$cur" == "$want" ]]; then info "${key} already ${want}"
  elif [[ -z "$cur" || "$UPDATE_ENV" == 1 ]]; then
    ENV_SET_VAL="$want" env_set "$ENV_FILE" "$key" || die "could not write ${key} to apps/teams/.env"
    info "wrote ${key}=${want} to apps/teams/.env"
  else
    warn "${key} in apps/teams/.env is ${cur}, but the service ingress is ${want}; left it (re-run with --update-env to overwrite)"
    ENV_MISMATCH=1
  fi
}
if (( CREATE || UPDATE_ENV )); then
  step "Reading the ingress URL"
  ingress=""; pl_ingress=""
  wait_until=$(( $(date +%s) + ${INGRESS_TIMEOUT_SECS:-120} ))
  while :; do
    endpoints="$(snow_sql --format json -q "SHOW ENDPOINTS IN SERVICE $SERVICE" 2>/dev/null || echo '[]')"
    ingress="$(python3 -c "import sys,json;print(next((r.get('ingress_url') or '' for r in json.load(sys.stdin) if r.get('ingress_url')),''))" <<<"$endpoints" 2>/dev/null || true)"
    pl_ingress="$(python3 -c "import sys,json;print(next((r.get('privatelink_ingress_url') or '' for r in json.load(sys.stdin) if r.get('privatelink_ingress_url')),''))" <<<"$endpoints" 2>/dev/null || true)"
    [[ -n "$ingress" && "$ingress" != *provisioning* && "$ingress" != *' '* ]] && break
    if (( $(date +%s) > wait_until )); then ingress=""; break; fi
    sleep 10
  done
  if [[ -z "$ingress" ]]; then
    warn "ingress URL not ready yet: run SHOW ENDPOINTS IN SERVICE $SERVICE later and set SPCS_INGRESS_HOST / SPCS_BASE (or re-run with --no-build --update-env)"
  else
    info "ingress: https://${ingress}"
    sync_env_key SPCS_INGRESS_HOST "$ingress"
    if [[ "$NETWORK_MODE" == privatelink ]]; then
      if [[ -n "$pl_ingress" ]]; then sync_env_key SPCS_BASE "https://${pl_ingress}"
      else warn "no privatelink_ingress_url on the endpoint yet; set SPCS_BASE=https://<privatelink_ingress_url> by hand"; fi
    else
      sync_env_key SPCS_BASE "https://${ingress}"
    fi
  fi
fi

# ── 7. Smoke test (skipped on a first install until the edge Worker exists) ───
WORKER_NAME="$(envval EDGE_WORKER_NAME)"; WORKER_NAME="${WORKER_NAME:-$(envval PAGES_PROJECT)}"
WORKER_NAME="$(resolve_worker_name "$WORKER_NAME" "$TAB_HOST" agents-embed-teams)"
if (( CREATE )) && ! worker_exists "$WORKER_NAME" "$REPO_ROOT/packages/teams-edge"; then
  step "Smoke test"
  info "skipped: the edge Worker ${WORKER_NAME} does not exist yet (or wrangler is not logged in)."
  info "Next: mint-svc-pat.sh, set-svc-network-policy.sh, set-edge-secrets.sh --create, deploy-tab.sh --create, then smoke-test.sh."
else
  step "Smoke test"
  ENV_FILE="$ENV_FILE" bash "$REPO_ROOT/apps/teams/scripts/smoke-test.sh" ${CONN:+-c "$CONN"} \
    || warn "smoke test reported failures (the roll itself succeeded); see above"
fi
(( ENV_MISMATCH == 0 )) || die "apps/teams/.env disagrees with the live ingress (see above); the service itself is fine"
