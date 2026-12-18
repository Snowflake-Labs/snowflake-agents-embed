#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Fails if a script puts -c / --connection before the snow subcommand (snow 3.x: "No such option: -c").
# Put it after the subcommand (`snow sql -c demo`) or set SNOWFLAKE_DEFAULT_CONNECTION_NAME.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bad="$(grep -rnE '\bsnow +(-c|--connection)\b|SNOW=\(snow +(-c|--connection)\b' apps scripts --include='*.sh' --include='*.mjs' --include='*.py' 2>/dev/null \
  | grep -v node_modules | grep -vE '^[^:]+:[0-9]+:[[:space:]]*#' | grep -v 'check-snow-connection-flag.sh' || true)"
if [[ -n "$bad" ]]; then
  echo "snow connection flag before the subcommand (use 'snow sql -c <conn>' or SNOWFLAKE_DEFAULT_CONNECTION_NAME):" >&2
  echo "$bad" >&2
  exit 1
fi
echo "ok  snow -c always follows the subcommand"
