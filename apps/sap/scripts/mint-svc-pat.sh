#!/usr/bin/env bash
# Mint the edge's service PAT on AGENTS_SAP_SVC with ROLE_RESTRICTION = AGENTS_SAP_USER and save it to
# apps/sap/.env as SPCS_PAT (mktemp + mv, mode 0600). Plan only unless --apply. Refuses when SPCS_PAT is
# already set or the token already exists, unless --replace (which removes the old token first). Never
# echoes the token.
#   bash apps/sap/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace] [--any-user]
# The implementation is scripts/lib/pat.sh (shared by every host). snow uses -c, else SNOWFLAKE_CONNECTION from .env.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
# shellcheck disable=SC2034  # read by pat_main
HOST_PREFIX=AGENTS_SAP
DEFAULT_USER=AGENTS_SAP_SVC
PAT_NAME=AGENTS_SAP_INGRESS_PAT
ROLE="AGENTS_SAP_USER"
PAT_COMMENT='SAP edge -> SPCS ingress'
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"
