#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Names shared by the Teams scripts so create and teardown cannot drift.

# bot_name BOT_APP_ID [RUN_ID] — Azure Bot resource name. An explicit BOT_NAME in .env wins in the callers.
bot_name() {
  if [[ -n "${2:-}" ]]; then printf 'agents-teams-bot-e2e-%s' "$2"
  elif [[ -n "${1:-}" ]]; then printf 'agents-teams-bot-%s' "${1:0:8}"
  else printf 'agents-teams-bot'; fi
}

# derive_e2e_names RUN_ID — every object a Teams e2e run owns. Sourced by teardown.sh (and the stack script)
# so creation and removal cannot disagree. Needs ROOT.
derive_e2e_names() {
  RUN_ID="$1"
  local u; u="$(printf '%s' "$RUN_ID" | tr '[:lower:]' '[:upper:]')"
  DB=AGENTS_TEAMS_APP_DB
  SERVICE="${DB}.PUBLIC.AGENTS_TEAMS_E2E_${u}"
  SECRET_SCHEMA="CONFIG_E2E_${u}"
  EAI="AGENTS_TEAMS_E2E_${u}_EAI"
  INGRESS_POLICY="AGENTS_TEAMS_E2E_${u}_INGRESS_POLICY"
  OAUTH_INT="CORTEX_TEAMS_E2E_${u}_OAUTH"
  PAT_NAME="AGENTS_TEAMS_E2E_${u}_PAT"
  APP_NAME="AGENTS_TEAMS_E2E_${u}_APP"
  AGENT_FQN="SUPERSTORE.AGENTS.E2E_${u}"
  WORKER="agents-teams-e2e-${RUN_ID}"
  BOT_RESOURCE="$(bot_name "" "$RUN_ID")"
  OUT_ENV="$ROOT/apps/teams/.env.e2e.${RUN_ID}"
  MANIFEST_FILE="$ROOT/apps/teams/.e2e/${RUN_ID}.manifest"
  PROTECTED_NAMES="AGENTS_TEAMS AGENTS_TEAMS_APP_DB AGENTS_TEAMS_APP_POOL AGENTS_TEAMS_SVC AGENTS_TEAMS_EAI BOT_FRAMEWORK_EAI CORTEX_TEAMS_OAUTH AGENTS_TEAMS_SPCS_POLICY AGENTS_TEAMS_INGRESS_POLICY AGENTS_TEAMS_POOL_POLICY AGENTS_TEAMS_PL_INGRESS_POLICY agents-embed-teams agents-teams-rg agents-teams-bot agents_teams_app agents_teams_package"
}
