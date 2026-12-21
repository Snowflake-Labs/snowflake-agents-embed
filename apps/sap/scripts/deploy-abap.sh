#!/usr/bin/env bash
# Install or update the SAP-side objects over ADT: tables, classes, the UI5 plugin (BSP ZSFAGENTS_UI), the ICF node
# /sap/bc/zsfagents, the roles and the configuration rows.
#   deploy-abap.sh [--create] [--e2e-users] [--skip-ui5] [--dry-run]
#   --create      first install: also creates the ICF node and seeds roles and configuration (rows already there are kept)
#   --e2e-users   also creates the SFA_E2E_* service users from apps/sap/.env.test (only these names, never an existing user)
#   --skip-ui5    leave the BSP alone (ABAP objects only)
#   --dry-run     print the plan and exit
# Needs a developer user (S_DEVELOP, S_ADT_RES) in SAP_DEPLOY_USER. Reads only apps/sap/.env (and .env.test for --e2e-users).
# Nothing rendered is written to disk or git; passwords go to adt.py through the environment, never argv.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
TEST_ENV="${TEST_ENV:-$ROOT/apps/sap/.env.test}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
ADT=(python3 -I "$ROOT/apps/sap/scripts/lib/adt.py")
ABAP="$ROOT/apps/sap/abap"
CREATE=0; USERS=0; UI5=1; DRY=0
for a in "$@"; do
  case "$a" in
    --create) CREATE=1 ;;
    --e2e-users) USERS=1 ;;
    --skip-ui5) UI5=0 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $a" ;;
  esac
done
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found (copy apps/sap/.env.example)"
for k in SAP_BASE_URL SAP_CLIENT SAP_DEPLOY_USER SAP_DEPLOY_PASSWORD SAP_EDGE_URL; do [[ -n "$(envval "$k")" ]] || die "$k is not set in $ENV_FILE"; done
PACKAGE="$(envval SAP_ABAP_PACKAGE)"; PACKAGE="${PACKAGE:-\$ZSFAGENTS}"
EDGE="$(envval SAP_EDGE_URL)"; EDGE="${EDGE%/}"
[[ "$EDGE" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SAP_EDGE_URL must be a bare https origin"
AUD="$(envval SAP_JWT_AUDIENCE)"; AUD="${AUD:-$EDGE}"
ROLE_USERS="$(envval SAP_ROLE_USERS)"; ROLE_ADMINS="$(envval SAP_ROLE_ADMINS)"; ROLE_ADMINS="${ROLE_ADMINS:-$(envval SAP_DEPLOY_USER)}"
(( USERS == 0 )) || [[ -f "$TEST_ENV" ]] || die "--e2e-users needs $TEST_ENV (copy apps/sap/.env.test.example)"

step "Plan: package $PACKAGE on client $(envval SAP_CLIENT); edge $EDGE"
info "tables and classes from apps/sap/abap/src"
(( UI5 == 1 )) && info "UI5 plugin from apps/sap/abap/ui5/webapp as ZSFAGENTS_UI"
(( CREATE == 1 )) && info "ICF node /sap/bc/zsfagents and ICF node /sap/bc/zsfagents_gui (anonymous, service user SFA_GUI_SVC), transaction ZSFAGENTS_GUI, roles ZSFAGENTS_USER/ZSFAGENTS_ADMIN, configuration rows (kept if present)"
(( USERS == 1 )) && info "e2e service users SFA_E2E_AGT, SFA_E2E_NOR, SFA_E2E_UNM"
(( DRY == 0 )) || exit 0

python3 -I "$ROOT/apps/sap/scripts/lib/gen_gui_js.py" --check || die "zcl_sfagents_gui_js is stale: run apps/sap/scripts/lib/gen_gui_js.py and stage the result"
step "Deploying the ABAP objects"
"${ADT[@]}" deploy "$ENV_FILE" "$ABAP/src" --package "$PACKAGE"
if (( UI5 == 1 )); then
  step "Deploying the UI5 plugin"
  "${ADT[@]}" deploy-ui5 "$ENV_FILE" "$ABAP/ui5/webapp" ZSFAGENTS_UI --package "$PACKAGE"
fi
if (( CREATE == 1 )); then
  step "Creating the ICF node"
  "${ADT[@]}" run "$ENV_FILE" ZCL_SFA_SETUP "$ABAP/setup/icf.abap" "PACKAGE=$PACKAGE"
  step "Creating the signing PSE (kept if present)"
  "${ADT[@]}" run "$ENV_FILE" ZCL_SFA_SETUP "$ABAP/setup/pse.abap" APPLICATION=ZSFAGT
  step "Creating the SAP GUI service user, its anonymous ICF node and the transaction"
  # A fresh password every run: it is stored only in the node's logon data and never printed.
  ADT_SERVICE_PASSWORD="$(openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | cut -c1-24)aA1#" \
    "${ADT[@]}" run "$ENV_FILE" ZCL_SFA_SETUP "$ABAP/setup/gui.abap" "PACKAGE=$PACKAGE" SERVICE_USER=SFA_GUI_SVC
  "${ADT[@]}" run "$ENV_FILE" ZCL_SFA_SETUP "$ABAP/setup/tcode.abap" "PACKAGE=$PACKAGE"
  step "Seeding roles and configuration"
  "${ADT[@]}" run "$ENV_FILE" ZCL_SFA_SETUP "$ABAP/setup/seed.abap" "USERS=$ROLE_USERS" "ADMINS=$ROLE_ADMINS" "AUDIENCE=$AUD" \
    "EDGE_ORIGIN=$EDGE" "GUI_BASE_URL=$(envval SAP_BASE_URL)" WRITEBACK=X KINDS=openApp,openUrl,setFilter UPDATABLE= CREATABLE=
fi
if (( USERS == 1 )); then
  step "Creating the e2e users"
  ENV_FILE="$TEST_ENV"
  for k in SFA_E2E_AGT_PASSWORD SFA_E2E_NOR_PASSWORD SFA_E2E_UNM_PASSWORD; do [[ -n "$(envval "$k")" ]] || die "$k is not set in $TEST_ENV"; done
  ADT_PW_AGENT="$(envval SFA_E2E_AGT_PASSWORD)" ADT_PW_NOROLE="$(envval SFA_E2E_NOR_PASSWORD)" ADT_PW_UNMAPPED="$(envval SFA_E2E_UNM_PASSWORD)" \
    "${ADT[@]}" run "$ROOT/apps/sap/.env" ZCL_SFA_SETUP "$ABAP/setup/users.abap"
fi
step "Done. Verify with apps/sap/scripts/smoke-test.sh"
