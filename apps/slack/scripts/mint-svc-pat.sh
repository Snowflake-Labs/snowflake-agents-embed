#!/usr/bin/env bash
# Mint the edge's service PAT on AGENTS_SLACK_SVC with ROLE_RESTRICTION = AGENTS_SLACK_USER and save it to
# apps/slack/.env as SPCS_PAT (mktemp + mv, mode 0600). Plan only unless --apply. Refuses when SPCS_PAT is
# already set or the token already exists, unless --replace (which removes the old token first; a re-install needs
# it too, when SPCS_PAT is left over from a dropped user). Never echoes the token.
#   bash apps/slack/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace] [--any-user]
# The work is scripts/lib/pat.sh; --user must be an AGENTS_SLACK_* user unless --any-user.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
HOST_PREFIX="AGENTS_SLACK"
DEFAULT_USER="AGENTS_SLACK_SVC"
PAT_NAME="AGENTS_SLACK_INGRESS_PAT"
ROLE="AGENTS_SLACK_USER"
PAT_COMMENT="Slack edge -> SPCS ingress"
case "${1:-}" in -h|--help) sed -n '2,7p' "$0"; exit 0 ;; esac
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"
