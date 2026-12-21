#!/usr/bin/env bash
# Mint the edge's service PAT AGENTS_SN_EDGE on AGENTS_SN_SVC with ROLE_RESTRICTION = AGENTS_SN_USER and save it to
# apps/servicenow/.env as SPCS_PAT (mktemp + mv, mode 0600). Plan only unless --apply. Refuses when SPCS_PAT is already
# set or the token already exists, unless --replace (which removes the old token first). Never echoes the token.
#   bash apps/servicenow/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace] [--any-user]
# Shared implementation: scripts/lib/pat.sh.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
HOST_PREFIX=AGENTS_SN
DEFAULT_USER=AGENTS_SN_SVC
PAT_NAME=AGENTS_SN_EDGE
ROLE="AGENTS_SN_USER"
PAT_COMMENT='ServiceNow edge -> SPCS ingress'
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"
