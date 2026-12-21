#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Drop a network policy that may still be attached to users. Source after log.sh and snow.sh; sets no shell options.

# _policy_attached_user ERROR_TEXT — prints the user named in a 001492 "attached to USER with name X" error, else nothing.
# snow wraps errors in a box (│ ... │) and may break the line anywhere, so strip the frame and join the lines first.
_policy_attached_user() {
  printf '%s' "$1" | python3 -c '
import re, sys
text = sys.stdin.read()
text = re.sub(r"[─-╿]", " ", text)
text = re.sub(r"\s+", " ", text)
m = re.search(r"attached to USER with name\s+\"?([A-Za-z0-9_$]+)\"?", text, re.I)
print(m.group(1) if m else "")'
}

# detach_and_drop_policy NAME PREFIX... — DROP NETWORK POLICY IF EXISTS NAME. While Snowflake refuses because a user still
# carries it (001492), unset it from that user only if the user's name starts with one of PREFIX (case-insensitive) and
# the user's own NETWORK_POLICY is NAME, then retry (at most 10 times). Any other user, or an account or integration
# attachment, is reported and left alone, and the function returns 1. With POLICY_DETACH_DRY=1 it prints the first
# DROP only.
detach_and_drop_policy() {
  local name="$1"; shift
  local -a prefixes=("$@")
  [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { warn "detach_and_drop_policy: bad policy name ${name}"; return 1; }
  [[ ${#prefixes[@]} -gt 0 ]] || { warn "detach_and_drop_policy: no user prefixes given"; return 1; }
  if [[ "${POLICY_DETACH_DRY:-0}" == 1 ]]; then
    echo "  DROP NETWORK POLICY IF EXISTS ${name}  (first unsetting it from ${prefixes[*]}* users that carry it)"
    return 0
  fi
  local i out user up p ok cur
  for ((i = 0; i < 10; i++)); do
    if out="$(snow_sql -q "DROP NETWORK POLICY IF EXISTS ${name}" 2>&1)"; then
      info "dropped network policy ${name} (or it was absent)"
      return 0
    fi
    user="$(_policy_attached_user "$out")"
    if [[ -z "$user" ]]; then
      warn "DROP NETWORK POLICY ${name} failed and names no user; is it the account policy or on an integration?"
      printf '%s\n' "$out" | sed 's/^/    /' | tail -5 >&2
      return 1
    fi
    up="$(printf '%s' "$user" | tr '[:lower:]' '[:upper:]')"
    ok=0
    for p in "${prefixes[@]}"; do
      [[ "$up" == "$(printf '%s' "$p" | tr '[:lower:]' '[:upper:]')"* ]] && ok=1
    done
    if [[ "$ok" == 0 ]]; then
      warn "network policy ${name} is attached to user ${user}, which is not one of ours (${prefixes[*]}); left it. Unset it by hand if intended."
      return 1
    fi
    cur="$(snow_sql --format json -q "SHOW PARAMETERS LIKE 'NETWORK_POLICY' IN USER ${user}" 2>/dev/null \
      | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d[0]["value"] if d and d[0].get("level")=="USER" else "")' 2>/dev/null || true)"
    if [[ "$(printf '%s' "$cur" | tr '[:lower:]' '[:upper:]')" != "$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')" ]]; then
      warn "Snowflake says ${user} carries ${name}, but its user-level policy reads \"${cur}\"; not unsetting"
      return 1
    fi
    info "unsetting ${name} from ${user}"
    snow_sql -q "ALTER USER ${user} UNSET NETWORK_POLICY" >/dev/null || { warn "could not unset the policy on ${user}"; return 1; }
  done
  warn "network policy ${name} is still attached after 10 detaches; re-run"
  return 1
}
