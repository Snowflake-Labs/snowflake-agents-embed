#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Snowflake CLI wrappers that honour $CONN (a `snow` connection name; empty = the default connection).
# Source this file; it sets no shell options.

snow_sql() {
  if [[ -n "${CONN:-}" ]]; then
    snow sql -c "$CONN" --enable-templating none "$@"
  else
    snow sql --enable-templating none "$@"
  fi
}

snow_registry_login() {
  if [[ -n "${CONN:-}" ]]; then
    snow spcs image-registry login -c "$CONN"
  else
    snow spcs image-registry login
  fi
}
