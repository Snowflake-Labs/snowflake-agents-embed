#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Write keys to a host .env. Source this file; it sets no shell options. Bash 3.2 safe.

# env_set FILE KEY — sets KEY to $ENV_SET_VAL (read from the environment, so the value never reaches argv or ps).
# Writes a 0600 temp file next to FILE, then moves it over FILE, so a failure never leaves FILE half-written.
# Replaces the first KEY= line (leading whitespace allowed) or appends one. FILE is created if missing.
# An empty value is refused (ENV_SET_ALLOW_EMPTY=1 to clear a key on purpose): ENV_SET_VAL="$(cmd)" env_set … does not
# stop on a failing cmd under set -e, and writing the empty result would wipe a working credential.
env_set() {
  local file="$1" key="$2" tmp
  [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "env_set: bad key ${key}" >&2; return 1; }
  [[ -n "${ENV_SET_VAL:-}" || "${ENV_SET_ALLOW_EMPTY:-}" == 1 ]] || { echo "env_set: empty value for ${key}; not written" >&2; return 1; }
  [[ -e "$file" ]] || { ( umask 077; : > "$file" ) || return 1; }
  tmp="$(mktemp "${file}.XXXXXX")" || return 1
  chmod 600 "$tmp"
  ENV_SET_KEY="$key" awk '
    BEGIN { k = ENVIRON["ENV_SET_KEY"]; v = ENVIRON["ENV_SET_VAL"]; done = 0 }
    {
      line = $0
      sub(/^[ \t]+/, "", line)
      if (!done && index(line, k) == 1 && substr(line, length(k) + 1) ~ /^[ \t]*=/) { print k "=" v; done = 1; next }
      print
    }
    END { if (!done) print k "=" v }
  ' "$file" > "$tmp" || { rm -f "$tmp"; return 1; }
  mv "$tmp" "$file" || { rm -f "$tmp"; return 1; }
  chmod 600 "$file"
}
