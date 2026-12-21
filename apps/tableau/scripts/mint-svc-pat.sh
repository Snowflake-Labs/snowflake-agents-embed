#!/usr/bin/env bash
# Mint the edge's service PAT on AGENTS_TABLEAU_SVC with ROLE_RESTRICTION = AGENTS_TABLEAU_USER and save it to
# apps/tableau/.env as SPCS_PAT (and SNOWFLAKE_PAT when TABLEAU_AUTH_MODE is pat or local-pat). Plan only unless
# --apply. Refuses when SPCS_PAT is already set or the token exists, unless --replace (which removes the old token
# first). Never echoes the token. The logic is scripts/lib/pat.sh.
#   bash apps/tableau/scripts/mint-svc-pat.sh [-c <conn>] [--user NAME] [--days N] [--apply] [--replace]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/tableau/.env}"
HOST_PREFIX="AGENTS_TABLEAU"
DEFAULT_USER="AGENTS_TABLEAU_SVC"
PAT_NAME="AGENTS_TABLEAU_INGRESS_PAT"
ROLE="AGENTS_TABLEAU_USER"
PAT_COMMENT="Tableau edge -> SPCS ingress"
# shellcheck source=../../../scripts/lib/pat.sh
source "$ROOT/scripts/lib/pat.sh"
pat_main "$@"

# pat and local-pat containers call Cortex with the same role-restricted PAT (SNOWFLAKE_PAT secret).
if [[ " $* " == *" --apply "* ]]; then
  case "$(envval TABLEAU_AUTH_MODE)" in
    pat|local-pat)
      ENV_SET_VAL="$(envval SPCS_PAT)" env_set "$ENV_FILE" SNOWFLAKE_PAT || die "could not write SNOWFLAKE_PAT to $ENV_FILE"
      info "also saved it as SNOWFLAKE_PAT (pat modes); push it with fill-dev-secrets.sh" ;;
  esac
fi
