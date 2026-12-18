#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Names of every object a ServiceNow e2e stack owns. Sourced by teardown.sh and the e2e stack scripts so
# creation and teardown can never disagree. Needs MODE_ARG and ROOT; RUN_ID is optional (empty = the
# long-lived per-mode stack).

derive_e2e_names() {
  case "$MODE_ARG" in
    external-oauth) SLUG=extoauth; SLUG_U=EXTOAUTH ;;
    snowflake-oauth) SLUG=sfoauth; SLUG_U=SFOAUTH ;;
    keypair-service) SLUG=keypair; SLUG_U=KEYPAIR ;;
    pat) SLUG=pat; SLUG_U=PAT ;;
    *) die "unknown mode: ${MODE_ARG:-<none>}" ;;
  esac
  local run_u=""
  if [[ -n "${RUN_ID:-}" ]]; then
    run_u="$(printf '%s' "$RUN_ID" | tr '[:lower:]' '[:upper:]')"
    SLUG="${SLUG}-e2e-${RUN_ID}"
    SLUG_U="${SLUG_U}_E2E_${run_u}"
  fi
  OUT_ENV="$ROOT/apps/servicenow/.env.e2e.${MODE_ARG}${RUN_ID:+-$RUN_ID}"
  SERVICE="AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN_E2E_${SLUG_U}"
  SECRET_SCHEMA="CONFIG_${SLUG_U}"
  WORKER="agents-embed-servicenow-${SLUG}"
  EXT_INT="AGENTS_SN_E2E_EXTOAUTH${RUN_ID:+_$run_u}"
  OAUTH_INT="AGENTS_SN_E2E_OAUTH${RUN_ID:+_$run_u}"
  E2E_KP_USER="AGENTS_SN_E2E_KEYPAIR${RUN_ID:+_$run_u}"
  AGENT_FQN=""
  [[ -z "${RUN_ID:-}" ]] || AGENT_FQN="SUPERSTORE.AGENTS.E2E_${run_u}"
  MANIFEST_FILE="$ROOT/apps/servicenow/.e2e/${MODE_ARG}${RUN_ID:+-$RUN_ID}.manifest"
  # e2e users deploy-sn.sh --e2e-users creates on the instance.
  E2E_SN_USERS="sn_e2e_agent sn_e2e_employee sn_e2e_noaccess"
  # The shared install (install doc §4). No e2e script may create, alter or drop these.
  PROTECTED_NAMES="AGENTS_SN AGENTS_SN_SVC AGENTS_SN_APP_DB AGENTS_SN_APP_POOL AGENTS_SN_EAI AGENTS_SN_USER"
  PROTECTED_NAMES="$PROTECTED_NAMES AGENTS_SN_EXTOAUTH AGENTS_SN_OAUTH AGENTS_SN_INGRESS_POLICY CONFIG PUBLIC agents-embed-servicenow"
}
