#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Guards for scripts that delete things. Source this file after log.sh; it sets no shell options.

# require_run_id ID — run ids are short and lowercase so they are safe in SQL identifiers and Worker names.
require_run_id() {
  [[ "$1" =~ ^[a-z0-9]{1,8}$ ]] || die "run id \"$1\" must be 1-8 lowercase letters or digits"
}

# require_not_protected NAME... — refuse the long-lived stacks, whatever the caller derived.
# PROTECTED_NAMES is a space-separated, case-insensitive list set by the caller.
require_not_protected() {
  local n p
  for n in "$@"; do
    for p in ${PROTECTED_NAMES:-}; do
      [[ "$(printf '%s' "$n" | tr '[:lower:]' '[:upper:]')" == "$(printf '%s' "$p" | tr '[:lower:]' '[:upper:]')" ]] \
        && die "refusing to touch protected object ${n}"
    done
  done
  return 0
}

# require_e2e_name NAME... — a name derived for a --run stack must carry the E2E marker.
require_e2e_name() {
  local n
  for n in "$@"; do
    [[ "$n" == *E2E* || "$n" == *e2e* ]] || die "refusing ${n}: run stacks must carry the E2E marker"
  done
  return 0
}

# require_account_match EXPECTED — compares CURRENT_ACCOUNT_NAME() with the env's account name before any DROP.
# EXPECTED is the account name (the part after the org, case-insensitive); an empty value skips the check
# with a warning. Needs snow_sql.
require_account_match() {
  local want="$1" got
  [[ -n "$want" ]] || { warn "no expected account name set; skipping the account check"; return 0; }
  got="$(snow_sql --format json -q "SELECT CURRENT_ACCOUNT_NAME() AS A" 2>/dev/null \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["A"])' 2>/dev/null || true)"
  [[ -n "$got" ]] || die "could not read CURRENT_ACCOUNT_NAME(); is the snow connection working?"
  want="${want##*-}"
  [[ "$(printf '%s' "$got" | tr '[:lower:]' '[:upper:]')" == "$(printf '%s' "$want" | tr '[:lower:]' '[:upper:]')" ]] \
    || die "connected to account ${got}, but the env targets ${want}; refusing to change anything"
  info "account ${got} matches"
}
