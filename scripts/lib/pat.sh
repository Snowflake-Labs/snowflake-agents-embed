#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Mint the edge's service PAT (shared by every host's mint-svc-pat.sh). Source after setting, in the wrapper:
#   ENV_FILE       apps/<host>/.env
#   HOST_PREFIX    e.g. AGENTS_JIRA: --user must start with it (unless --any-user)
#   DEFAULT_USER   e.g. AGENTS_JIRA_SVC
#   PAT_NAME       e.g. AGENTS_JIRA_INGRESS_PAT
#   ROLE           e.g. AGENTS_JIRA_USER (the PAT's ROLE_RESTRICTION)
#   PAT_COMMENT    e.g. 'Jira edge -> SPCS ingress'
#   PAT_OLD_NAMES  optional; earlier names of the same token (default ${HOST_PREFIX}_EDGE and ${HOST_PREFIX}_INGRESS_PAT,
#                  minus PAT_NAME). They count as the existing token, and --replace removes them too.
# then call pat_main "$@". It sets no shell options; the wrapper runs under set -euo pipefail.
#
# Plan only unless --apply. Refuses when SPCS_PAT is already set or the token exists, unless --replace (which removes
# the old token first). Saves SPCS_PAT with env_set (mktemp + mv, 0600). Never echoes the token.
_PAT_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=log.sh
source "$_PAT_LIB/log.sh"
# shellcheck source=env.sh
source "$_PAT_LIB/env.sh"
# shellcheck source=env-write.sh
source "$_PAT_LIB/env-write.sh"
# shellcheck source=snow.sh
source "$_PAT_LIB/snow.sh"
# shellcheck source=guard.sh
source "$_PAT_LIB/guard.sh"

pat_usage() {
  echo "usage: $(basename "$0") [-c <conn>] [--user NAME] [--days N] [--apply] [--replace] [--any-user]"
}

# pat_existing — prints each of PAT_NAME and PAT_OLD_NAMES that USER_NAME has, one per line.
pat_existing() {
  local existing
  existing="$(snow_sql --silent --format json -q "SHOW USER PROGRAMMATIC ACCESS TOKENS FOR USER ${USER_NAME}")" \
    || die "could not list PATs for ${USER_NAME} (does the user exist? run the bootstrap SQL first)"
  NAMES="$PAT_NAME ${PAT_OLD_NAMES-${HOST_PREFIX}_EDGE ${HOST_PREFIX}_INGRESS_PAT}" python3 -c '
import json, os, sys
want = []
for n in os.environ["NAMES"].upper().split():
    if n not in want:
        want.append(n)
have = {str(r.get("name", "")).upper() for r in json.loads(sys.stdin.read() or "[]")}
print("\n".join(n for n in want if n in have))' <<<"$existing"
}

pat_main() {
  : "${ENV_FILE:?}" "${HOST_PREFIX:?}" "${DEFAULT_USER:?}" "${PAT_NAME:?}" "${ROLE:?}"
  local days=90 apply=0 replace=0 any_user=0
  CONN="${CONN:-}"; USER_NAME="$DEFAULT_USER"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -c|--connection) CONN="${2:?-c needs a value}"; shift 2 ;;
      --user) USER_NAME="${2:?--user needs a value}"; shift 2 ;;
      --days) days="${2:?--days needs a number}"; shift 2 ;;
      --apply) apply=1; shift ;;
      --replace) replace=1; shift ;;
      --any-user) any_user=1; shift ;;
      -h|--help) pat_usage; exit 0 ;;
      *) die "unknown argument: $1" ;;
    esac
  done
  [[ -f "$ENV_FILE" ]] || die "no $ENV_FILE (copy the app's .env.example)"
  [[ -n "$CONN" ]] || CONN="$(envval SNOWFLAKE_CONNECTION)"
  [[ "$USER_NAME" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "user \"$USER_NAME\" is not a plain identifier"
  if [[ "$any_user" == 0 && "$(printf '%s' "$USER_NAME" | tr '[:lower:]' '[:upper:]')" != "${HOST_PREFIX}_"* ]]; then
    die "user ${USER_NAME} is not a ${HOST_PREFIX}_* user; pass --any-user if that is intended"
  fi
  [[ "$days" =~ ^[0-9]+$ ]] && (( days >= 1 && days <= 365 )) || die "--days must be 1-365"

  local add remove
  [[ "$PAT_NAME" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "PAT_NAME is not a plain identifier"
  # --replace removes the old token before the ADD (Snowflake keeps one token per name), so nothing in the ADD may fail
  # on its text: the role must be an identifier and the comment's quotes are doubled.
  [[ "$ROLE" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "ROLE is not a plain identifier"
  local comment="${PAT_COMMENT:-edge -> SPCS ingress}"
  local q="'"
  comment="${comment//$q/$q$q}"
  add="ALTER USER ${USER_NAME} ADD PROGRAMMATIC ACCESS TOKEN ${PAT_NAME} ROLE_RESTRICTION = '${ROLE}' DAYS_TO_EXPIRY = ${days} COMMENT = '${comment}'"
  remove="ALTER USER ${USER_NAME} REMOVE PROGRAMMATIC ACCESS TOKEN ${PAT_NAME}"

  if (( apply == 0 )); then
    [[ -z "$(envval SPCS_PAT)" || "$replace" == 1 ]] \
      || die "SPCS_PAT is already set in $ENV_FILE; pass --replace to mint a new one (the old token is removed)"
    step "Plan (pass --apply to run):"
    (( replace )) && info "  ${remove};   (and any earlier name: ${PAT_OLD_NAMES-${HOST_PREFIX}_EDGE ${HOST_PREFIX}_INGRESS_PAT}; only those that exist)"
    info "  ${add};"
    info "  then write SPCS_PAT to ${ENV_FILE}"
    return 0
  fi
  command -v snow >/dev/null || die "snow (Snowflake CLI) not found on PATH"
  command -v python3 >/dev/null || die "python3 not found on PATH"
  require_account_match "$(envval SNOWFLAKE_ACCOUNT)"

  local found n
  found="$(pat_existing)"
  if [[ -n "$found" ]]; then
    (( replace )) || die "${USER_NAME} already has $(echo $found | tr ' ' ','); pass --replace to remove it and mint ${PAT_NAME}"
    for n in $found; do
      [[ "$n" =~ ^[A-Z_][A-Z0-9_]*$ ]] || die "unexpected token name ${n}"
      step "Removing the existing ${n}"
      snow_sql --silent -q "ALTER USER ${USER_NAME} REMOVE PROGRAMMATIC ACCESS TOKEN ${n}" >/dev/null || die "failed to remove ${n}"
    done
  elif [[ -n "$(envval SPCS_PAT)" && "$replace" == 0 ]]; then
    die "SPCS_PAT in $ENV_FILE is stale: ${USER_NAME} has no ${PAT_NAME} (was the user dropped and re-created?). Pass --replace to mint a new one"
  fi

  step "Minting ${PAT_NAME} (ROLE_RESTRICTION=${ROLE}, ${days} days)"
  local out tok
  out="$(mktemp)"; chmod 600 "$out"
  # shellcheck disable=SC2064
  trap "rm -f '$out'" EXIT
  snow_sql --silent --format json -q "$add" > "$out" || die "failed to mint ${PAT_NAME}"
  tok="$(python3 - "$out" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
row = rows[0] if isinstance(rows, list) and rows else {}
tok = row.get("token_secret") or row.get("TOKEN_SECRET") or ""
if not tok:
    sys.exit("no token_secret in the response")
print(tok)
PY
)" || die "could not read the minted token"
  rm -f "$out"
  ENV_SET_VAL="$tok" env_set "$ENV_FILE" SPCS_PAT || die "could not write SPCS_PAT to $ENV_FILE"
  tok=""
  info "saved SPCS_PAT to $ENV_FILE; push it to the edge with set-edge-secrets.sh"
  echo "ok"
}
