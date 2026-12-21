#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Names of every object a Tableau e2e stack owns. Sourced by e2e-stack.sh and teardown.sh so
# creation and teardown can never disagree. Needs MODE_ARG; RUN_ID is optional (empty = the
# long-lived per-mode stack).

derive_e2e_names() {
  case "$MODE_ARG" in
    snowflake-oauth) SLUG=sfoauth; SLUG_U=SFOAUTH ;;
    external-oauth) SLUG=extoauth; SLUG_U=EXTOAUTH ;;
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
  OUT_ENV="$ROOT/apps/tableau/.env.e2e.${MODE_ARG}${RUN_ID:+-$RUN_ID}"
  SERVICE="AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU_${SLUG_U}"
  SECRET_SCHEMA="CONFIG_${SLUG_U}"
  WORKER="agents-embed-tableau-${SLUG}"
  OAUTH_INT="AGENTS_TABLEAU_OAUTH_${SLUG_U}"
  EXT_INT="AGENTS_TABLEAU_EXTOAUTH${RUN_ID:+_E2E_$run_u}"
  E2E_KP_USER="AGENTS_TABLEAU_E2E_KEYPAIR${RUN_ID:+_$run_u}"
  # Only a --run stack gets its own agent; the long-lived per-mode stack keeps the shared one.
  AGENT_FQN=""
  [[ -z "${RUN_ID:-}" ]] || AGENT_FQN="SUPERSTORE.AGENTS.E2E_${run_u}"
  MANIFEST_FILE="$ROOT/apps/tableau/.e2e/${MODE_ARG}${RUN_ID:+-$RUN_ID}.manifest"
  # Shared by every mode's test principals; teardown.sh --shared drops them.
  E2E_AUTH_POLICY="AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU_E2E_AUTH"
  SHARED_POLICIES="AGENTS_TABLEAU_E2E_BLOCK_POLICY AGENTS_TABLEAU_OAUTH_POLICY"
  # Long-lived stacks and shared objects that a --run teardown must never touch.
  PROTECTED_NAMES="AGENTS_TABLEAU_SVC AGENTS_TABLEAU_APP_DB AGENTS_TABLEAU_APP_POOL AGENTS_TABLEAU_INGRESS_POLICY AGENTS_TABLEAU_E2E_NOGRANT AGENTS_TABLEAU_E2E_BLOCKED AGENTS_TABLEAU_E2E_BLOCK_POLICY AGENTS_TABLEAU_OAUTH_POLICY AGENTS_TABLEAU_E2E_AUTH TABLEAU_DESKTOP_OAUTH tableau_external_oauth"
}
