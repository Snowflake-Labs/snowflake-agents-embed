#!/usr/bin/env bash
# Install or update the Snowflake Agents scoped app on the ServiceNow instance, then write its properties.
#   deploy-sn.sh [--create] [--update] [--e2e-users] [--skip-build] [--dry-run]
#   --create      first install: refuses an instance where SERVICENOW_SCOPE already exists
#   --update      re-install over an existing app and overwrite its connection properties
#   --e2e-users   create or update sn_e2e_agent / sn_e2e_employee / sn_e2e_noaccess from apps/servicenow/.env.test
#                 and open the e2e write-back ceiling on the instance (all 7 kinds, incident.urgency/impact, incident_task)
#   --skip-build  install the rendered copy without running now-sdk build first (it must already have dist/)
#   --dry-run     render and build, print the planned instance calls; no network
# apps/servicenow/sn-app keeps the placeholder scope x_sfagents. This script renders a mktemp copy with
# SERVICENOW_SCOPE, builds it, and installs it with now-sdk in CI mode (OAuth client credentials). Rendered
# values never land in the repo. It sets only the connection properties (edge_url, auth_mode, default_agent,
# jwt_user_claim, jwt_issuer, snowflake_account_url, snowflake_role); the write-back properties keep their deny
# defaults unless --e2e-users, and an admin sets them on the instance (System Properties, x_<scope>.*). In
# external-oauth, an empty jwt_provider is linked to an existing "Snowflake Agents (<scope>)" provider (setup-cert.sh).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
TEST_ENV="${TEST_ENV_FILE:-$ROOT/apps/servicenow/.env.test}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/apps/servicenow/scripts/lib/sn.sh"

CREATE=0; UPDATE=0; USERS=0; BUILD=1; DRY=0
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --update) UPDATE=1 ;;
    --e2e-users) USERS=1 ;;
    --skip-build) BUILD=0 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
[[ "$CREATE" == 0 || "$UPDATE" == 0 ]] || die "--create and --update are exclusive"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found (copy apps/servicenow/.env.example)"

APP="$ROOT/apps/servicenow/sn-app"
PLACEHOLDER=x_sfagents
SCOPE="$(envval SERVICENOW_SCOPE)"
[[ "$SCOPE" =~ ^x_[a-z0-9_]+$ && ${#SCOPE} -le 18 ]] \
  || die "SERVICENOW_SCOPE=${SCOPE:-<empty>} must be x_<vendor prefix>_<name>, lowercase, at most 18 characters"
EDGE="$(envval SERVICENOW_EDGE_URL)"; EDGE="${EDGE%/}"
[[ "$EDGE" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SERVICENOW_EDGE_URL must be a bare https origin in $ENV_FILE"
MODE="$(envval SERVICENOW_AUTH_MODE)"; MODE="${MODE:-external-oauth}"
case "$MODE" in external-oauth|snowflake-oauth|pat|keypair-service|local-pat) ;; *) die "SERVICENOW_AUTH_MODE=$MODE" ;; esac
CLAIM="$(envval SERVICENOW_USER_CLAIM)"; CLAIM="${CLAIM:-user_name}"
case "$CLAIM" in email|user_name|employee_number) ;; *) die "SERVICENOW_USER_CLAIM=$CLAIM (expected email, user_name or employee_number)" ;; esac
[[ "$MODE" != external-oauth || "$CLAIM" != email ]] \
  || warn "SERVICENOW_USER_CLAIM=email: make sure users cannot edit sys_user.email (write ACL, or SSO/LDAP/SCIM masters it)"
(( USERS == 0 )) || [[ -f "$TEST_ENV" ]] || die "--e2e-users needs $TEST_ENV (copy apps/servicenow/.env.test.example)"
[[ -x "$APP/node_modules/.bin/now-sdk" ]] || die "now-sdk is not installed for the app: (cd apps/servicenow/sn-app && npm ci)"

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"; sn_cleanup' EXIT
step "Rendering the app with scope $SCOPE"
# The reader drains the pipe: bsdtar can exit at the end-of-archive marker, failing the writer's padding write.
( cd "$APP" && tar --exclude=node_modules --exclude=dist --exclude=target --exclude=.now -cf - . ) | ( cd "$WORK" && tar -xf - && cat >/dev/null )
ln -s "$APP/node_modules" "$WORK/node_modules"
SCOPE="$SCOPE" PLACEHOLDER="$PLACEHOLDER" python3 -I - "$WORK" <<'PY'
import os, pathlib, sys
root = pathlib.Path(sys.argv[1]); old, new = os.environ['PLACEHOLDER'], os.environ['SCOPE']
n = 0
for p in root.rglob('*'):
    if p.is_symlink() or not p.is_file() or 'node_modules' in p.parts:
        continue
    try:
        s = p.read_text()
    except UnicodeDecodeError:
        continue
    if old in s:
        p.write_text(s.replace(old, new)); n += 1
print(f'  rendered {n} file(s)')
PY
grep -rq "${PLACEHOLDER}[._]" "$WORK/src" "$WORK/now.config.json" 2>/dev/null && [[ "$SCOPE" != "$PLACEHOLDER" ]] \
  && die "placeholder scope left in the rendered copy"

if (( BUILD )); then
  step "Building (now-sdk build)"
  (cd "$WORK" && ./node_modules/.bin/now-sdk build >"$WORK/build.log" 2>&1) || { tail -30 "$WORK/build.log"; die "now-sdk build failed"; }
  info "built $(find "$WORK/dist/app" -type f | wc -l | tr -d ' ') record file(s)"
fi
INST="$(envval SERVICENOW_INSTANCE_URL)"; INST="${INST%/}"
ISSUER="$(envval SERVICENOW_JWT_ISSUER)"; ISSUER="${ISSUER:-$INST}"
# name<TAB>value: the connection properties, plus the e2e ceiling with --e2e-users.
PROPS="$(printf '%s\t%s\n' \
  edge_url "$EDGE" auth_mode "$MODE" default_agent "$(envval DEFAULT_AGENT_FQN)" jwt_user_claim "$CLAIM" \
  jwt_issuer "$ISSUER" snowflake_account_url "$(envval SERVICENOW_JWT_AUDIENCE)" snowflake_role "$(envval SNOWFLAKE_AGENTS_ROLE)")"
if (( USERS )); then
  PROPS+=$'\n'"$(printf '%s\t%s\n' allow_writeback true \
    writeback_kinds openRecord,openList,openUrl,addWorkNote,addComment,updateField,createRecord \
    updatable_fields '{"incident":["urgency","impact"]}' create_tables incident_task)"
fi
E2E_USERS="sn_e2e_agent (itil, $SCOPE.user), sn_e2e_employee (snc_internal if present, $SCOPE.user), sn_e2e_noaccess (itil)"
if (( DRY )); then
  info "dry run: scope=$SCOPE edge=$EDGE mode=$MODE claim=$CLAIM"
  info "would $( (( UPDATE )) && echo re-install || echo install ) $SCOPE on ${INST:-<SERVICENOW_INSTANCE_URL>} with now-sdk install (CI mode)"
  while IFS=$'\t' read -r k v; do info "would set $SCOPE.$k = $v"; done <<<"$PROPS"
  [[ "$MODE" != external-oauth ]] \
    || info "would link $SCOPE.jwt_provider to \"$(sn_jwt_provider_name "$SCOPE")\" if it is empty and that provider exists"
  (( USERS == 0 )) || info "would create or update $E2E_USERS"
  exit 0
fi

sn_init
step "Checking $SCOPE on $SN_BASE"
EXISTING="$(sn_scope_id "$SCOPE")"
if [[ -n "$EXISTING" ]]; then
  (( CREATE )) && die "$SCOPE is already installed on $SN_BASE. Re-run with --update to overwrite it."
  (( UPDATE )) || die "$SCOPE is already installed on $SN_BASE. Pass --update to re-install it and overwrite its properties."
else
  (( UPDATE )) && die "$SCOPE is not installed on $SN_BASE. First install: --create."
  (( CREATE )) || die "$SCOPE is not installed on $SN_BASE. First install: deploy-sn.sh --create."
fi

# now-sdk install re-applies the app's property records (even 'first install' ones), which would reset
# what an admin or setup-cert.sh set. Snapshot every <scope>.* value now and restore it after the install.
SNAP="$(mktemp)"; chmod 600 "$SNAP"; trap 'rm -rf "$WORK" "$SNAP"; sn_cleanup' EXIT
if [[ -n "$EXISTING" ]]; then
  sn_get "/api/now/table/sys_properties?sysparm_fields=name,value&sysparm_limit=200&sysparm_query=$(sn_q "nameSTARTSWITH$SCOPE.")" \
    | python3 -I -c 'import json,sys; [print(r["name"]+"\t"+r["value"]) for r in json.load(sys.stdin)["result"]]' > "$SNAP"
  info "saved $(wc -l < "$SNAP" | tr -d ' ') $SCOPE.* value(s) to restore after the install"
fi

step "Installing (now-sdk install, CI mode)"
if [[ "$SN_AUTH" == oauth ]]; then
  (cd "$WORK" && SN_SDK_NODE_ENV=SN_SDK_CI_INSTALL SN_SDK_AUTH_TYPE=oauth SN_SDK_INSTANCE_URL="$SN_BASE" \
    SN_SDK_OAUTH_CLIENT_ID="$(envval SERVICENOW_OAUTH_CLIENT_ID)" SN_SDK_OAUTH_CLIENT_SECRET="$(envval SERVICENOW_OAUTH_CLIENT_SECRET)" \
    ./node_modules/.bin/now-sdk install >"$WORK/install.log" 2>&1) || { tail -30 "$WORK/install.log"; die "now-sdk install failed"; }
else
  (cd "$WORK" && SN_SDK_NODE_ENV=SN_SDK_CI_INSTALL SN_SDK_AUTH_TYPE=basic SN_SDK_INSTANCE_URL="$SN_BASE" \
    SN_SDK_USER="$(envval SERVICENOW_USERNAME)" SN_SDK_USER_PWD="$(envval SERVICENOW_PASSWORD)" \
    ./node_modules/.bin/now-sdk install >"$WORK/install.log" 2>&1) || { tail -30 "$WORK/install.log"; die "now-sdk install failed"; }
fi
tail -3 "$WORK/install.log" | sed 's/^/  /'
[[ -n "$(sn_scope_id "$SCOPE")" ]] || die "install finished but $SCOPE is not on the instance"

if [[ -s "$SNAP" ]]; then
  restored=0
  while IFS=$'\t' read -r k v; do
    [[ "$(sn_find sys_properties "name=$k" value)" == "$v" ]] && continue
    sn_set_property "$k" "$v"; restored=$((restored + 1))
  done < "$SNAP"
  info "restored $restored $SCOPE.* value(s) the install had reset"
fi

step "Writing $SCOPE.* properties"
while IFS=$'\t' read -r k v; do sn_set_property "$SCOPE.$k" "$v"; info "set   $SCOPE.$k"; done <<<"$PROPS"
(( USERS )) || info "write-back properties left as they are (deny by default; set $SCOPE.allow_writeback and friends on the instance)"
if [[ "$MODE" == external-oauth && -z "$(sn_find sys_properties "name=$SCOPE.jwt_provider" value)" ]]; then
  # A provider made by setup-cert.sh before this install (or an install that reset the property) is linked again;
  # no key is made, so Snowflake keeps trusting the current one.
  if sn_link_jwt_provider "$SCOPE"; then
    info "linked $SCOPE.jwt_provider to the existing JWT provider \"$(sn_jwt_provider_name "$SCOPE")\" ($SN_JWT_PROVIDER)"
  else
    warn "$SCOPE.jwt_provider is empty and there is no JWT provider \"$(sn_jwt_provider_name "$SCOPE")\": run setup-cert.sh to create the signing key and provider"
  fi
fi

if (( USERS )); then
  step "E2E users: $E2E_USERS"
  role_id() { sn_find sys_user_role "name=$1"; }
  ensure_user() { # NAME PASSWORD EMAIL ROLE...
    local name="$1" pw="$2" email="$3"; shift 3
    [[ -n "$name" && -n "$pw" ]] || die "user name or password missing in $TEST_ENV"
    local id body r rid
    id="$(sn_find sys_user "user_name=$name")"
    # password_needs_reset=false, or the first sign-in lands on login_cpw.do.
    body="$(sn_json user_name "$name" first_name "Snowflake E2E" last_name "$name" email "$email" user_password "$pw" active true password_needs_reset false)"
    if [[ -n "$id" ]]; then
      sn_patch "/api/now/table/sys_user/$id?sysparm_input_display_value=true" "$body" >/dev/null
      info "updated $name"
    else
      id="$(sn_post "/api/now/table/sys_user?sysparm_input_display_value=true" "$body" | sn_field sys_id)"
      [[ -n "$id" ]] || die "could not create $name"
      info "created $name"
    fi
    for r in "$@"; do
      # ?role: grant when the instance has it (snc_internal needs the Explicit Roles plugin).
      local optional=0; [[ "$r" == \?* ]] && { optional=1; r="${r#\?}"; }
      rid="$(role_id "$r")"
      if [[ -z "$rid" ]]; then
        (( optional )) && { warn "  role $r not on this instance; skipped"; continue; }
        die "role $r not found on the instance"
      fi
      [[ -n "$(sn_find sys_user_has_role "user=$id^role=$rid")" ]] && continue
      sn_post /api/now/table/sys_user_has_role "$(sn_json user "$id" role "$rid")" >/dev/null
      info "  granted $r"
    done
  }
  tval() { ENV_FILE="$TEST_ENV" envval "$1"; }
  ensure_user "$(tval SN_AGENT_USER)" "$(tval SN_AGENT_PASSWORD)" "$(tval SN_AGENT_EMAIL)" itil "$SCOPE.user"
  ensure_user "$(tval SN_EMPLOYEE_USER)" "$(tval SN_EMPLOYEE_PASSWORD)" "$(tval SN_EMPLOYEE_EMAIL)" "?snc_internal" "$SCOPE.user"
  ensure_user "$(tval SN_NOACCESS_USER)" "$(tval SN_NOACCESS_PASSWORD)" "" itil
fi

step "Done"
info "Bridge page: $SN_BASE/${SCOPE}_chat.do?table=incident&sys_id=<sys_id>&fields=short_description,priority"
info "Place it in a workspace with UI Builder's iFrame component, or add the 'Snowflake Agents Chat' widget to a portal page."
