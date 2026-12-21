#!/usr/bin/env bash
# Mint the edge's service PAT AGENTS_WEBSDK_EDGE on AGENTS_WEBSDK_SVC with ROLE_RESTRICTION = AGENTS_WEBSDK_USER and save
# it to apps/web-sdk/.env as SPCS_PAT (mktemp + mv, mode 0600). Plan only unless --apply. Refuses when SPCS_PAT is
# already set or the token already exists, unless --replace (which removes the old token first). Never echoes the token.
#   bash apps/web-sdk/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace] [--any-user]
# Shared implementation: scripts/lib/pat.sh.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
HOST_PREFIX=AGENTS_WEBSDK
DEFAULT_USER=AGENTS_WEBSDK_SVC
PAT_NAME=AGENTS_WEBSDK_EDGE
ROLE="AGENTS_WEBSDK_USER"
PAT_COMMENT='Web SDK edge -> SPCS ingress'
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"
