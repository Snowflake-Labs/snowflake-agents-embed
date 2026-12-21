#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Snowflake CLI wrappers that honour $CONN (a `snow` connection name). With no -c, the host .env's
# SNOWFLAKE_CONNECTION is used (read through envval when ENV_FILE is readable), else the default connection.
# Source this file; it sets no shell options.

# snow_conn — prints the connection name snow_sql will use (empty = the snow default).
snow_conn() {
  if [[ -n "${CONN:-}" ]]; then
    printf '%s' "$CONN"
  elif [[ -n "${ENV_FILE:-}" && -r "${ENV_FILE}" && -f "${ENV_FILE}" ]] && declare -F envval >/dev/null; then
    envval SNOWFLAKE_CONNECTION
  fi
}

snow_sql() {
  local c
  c="$(snow_conn)"
  if [[ -n "$c" ]]; then
    snow sql -c "$c" --enable-templating none "$@"
  else
    snow sql --enable-templating none "$@"
  fi
}

snow_registry_login() {
  local c
  c="$(snow_conn)"
  if [[ -n "$c" ]]; then
    snow spcs image-registry login -c "$c"
  else
    snow spcs image-registry login
  fi
}
