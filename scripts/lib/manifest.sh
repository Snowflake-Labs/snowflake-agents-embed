#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Run manifest for e2e stacks: one "kind<TAB>name<TAB>scope" line per object a run created, so teardown
# removes exactly what the run made. Source this file; it sets no shell options.
# Set MANIFEST_FILE (apps/<host>/.e2e/<run>.manifest, gitignored) before calling.

# manifest_add KIND NAME SCOPE — idempotent append.
manifest_add() {
  [[ -n "${MANIFEST_FILE:-}" ]] || return 0
  mkdir -p "$(dirname "$MANIFEST_FILE")"
  local line
  line="$(printf '%s\t%s\t%s' "$1" "$2" "$3")"
  grep -qxF -- "$line" "$MANIFEST_FILE" 2>/dev/null || printf '%s\n' "$line" >> "$MANIFEST_FILE"
}

# manifest_each_reverse — prints the lines newest first (what teardown walks).
manifest_each_reverse() {
  [[ -f "${MANIFEST_FILE:-}" ]] || return 0
  awk '{a[NR]=$0} END {for (i=NR;i>0;i--) print a[i]}' "$MANIFEST_FILE"
}
