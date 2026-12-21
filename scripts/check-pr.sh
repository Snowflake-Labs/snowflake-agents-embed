#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Every check a PR must pass, run locally (GitHub Actions is not enabled on the public repos):
# typecheck, lint, unit tests, host seams, every host's offline script test (scripts/tests/dry-run.sh) and every
# host's PR e2e tier (mocked harness and local edge; each builds its harness first). Nothing touches a tenant.
#   bash scripts/check-pr.sh [--keep-going] [--only <substring>]
#   --keep-going  run every step and report all failures (default: stop at the first)
#   --only        run only steps whose name contains <substring> (e.g. --only jira)
# Each step's output goes to a log under $CHECK_PR_LOGS (default: a temp dir); the summary names it on failure.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/lib/log.sh"

KEEP=0; ONLY=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep-going) KEEP=1; shift ;;
    --only) ONLY="${2:?}"; shift 2 ;;
    -h|--help) sed -n '4,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

LOGS="${CHECK_PR_LOGS:-$(mktemp -d)}"
mkdir -p "$LOGS"

STEPS=(
  "typecheck|npm run typecheck"
  "lint|npm run lint"
  "unit tests|npm test"
  "host seams|npm run check:seams"
)
STEPS+=("dry-run scripts/lib|bash scripts/lib/tests/dry-run.sh")
for t in apps/*/scripts/tests/dry-run.sh; do
  h="${t#apps/}"; h="${h%%/*}"
  STEPS+=("dry-run ${h}|bash ${t}")
done
for s in $(node -e 'for (const k of Object.keys(require("./package.json").scripts)) if (/^e2e:[a-z-]+:(pr|edge)$/.test(k)) console.log(k)'); do
  STEPS+=("${s}|npm run ${s}")
done

RESULTS=(); FAILED=0
for entry in "${STEPS[@]}"; do
  name="${entry%%|*}"; cmd="${entry#*|}"
  [[ -z "$ONLY" || "$name" == *"$ONLY"* ]] || continue
  log="$LOGS/$(echo "$name" | tr ' :/' '---').log"
  step "$name"
  start=$SECONDS
  if bash -c "$cmd" >"$log" 2>&1; then
    RESULTS+=("ok    $(printf '%-24s' "$name") $((SECONDS - start))s")
  else
    RESULTS+=("FAIL  $(printf '%-24s' "$name") $((SECONDS - start))s  $log")
    FAILED=$((FAILED + 1))
    tail -20 "$log" >&2
    [[ "$KEEP" == 1 ]] || break
  fi
done

echo
printf '%s\n' "${RESULTS[@]}"
[[ "$FAILED" == 0 ]] || die "${FAILED} check(s) failed; logs in $LOGS"
echo "ok  all PR checks passed"
