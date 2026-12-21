#!/usr/bin/env bash
# Mint the edge's service PAT AGENTS_SFDC_EDGE on AGENTS_SFDC_SVC with ROLE_RESTRICTION = AGENTS_SFDC_USER and save it to
# apps/salesforce/.env as SPCS_PAT (mktemp + mv, mode 0600). Plan only unless --apply. Refuses when SPCS_PAT is already set
# or the token exists, unless --replace (which removes the old token first). Never echoes the token.
#   bash apps/salesforce/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace] [--any-user]
# The implementation is scripts/lib/pat.sh (shared by every host).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
# shellcheck disable=SC2034  # read by pat_main
HOST_PREFIX=AGENTS_SFDC
DEFAULT_USER=AGENTS_SFDC_SVC
PAT_NAME=AGENTS_SFDC_EDGE
ROLE="AGENTS_SFDC_USER"
PAT_COMMENT='Salesforce edge -> SPCS ingress'
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"
