#!/usr/bin/env bash
# Sigma e2e runner. Writes junit per project/mode and results/summary.md (feature x mode scorecard).
#   run-e2e.sh pr                      harness + edge-local (no creds, no Sigma login)
#   run-e2e.sh local                   features against sigma-server local-pat + a fake plugin host
#   run-e2e.sh live [mode]             setup, oauth-setup, mocked, cloud, chat-live, features, live under one mode (default snowflake-oauth)
#   run-e2e.sh matrix [modes...]       auth x modes, then features/chat-live/cloud/live/history/judge/node-edge
# Needs: apps/sigma/.env.test and .env.e2e.<mode> overlays (e2e-stack.sh up) and a saved session (save-session.sh).
# The live projects skip when the saved Sigma session is missing or expired; SIGMA_E2E_REQUIRE_SESSION=1 fails instead.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
CFG="apps/sigma/e2e/playwright.config.ts"
OUT="$ROOT/apps/sigma/e2e/results"
SUMMARY="$OUT/summary.md"
CMD="${1:-}"; shift || true
ALL_MODES=(snowflake-oauth external-oauth keypair-service pat)
FAILS=0
mkdir -p "$OUT/runs"
ROWS=()

run() { # project mode [extra env k=v ...]
  local project="$1" mode="$2"; shift 2
  local dir="$OUT/runs/${project}-${mode:-none}"
  rm -rf "$dir"; mkdir -p "$dir"
  echo "== $project (${mode:-no mode})"
  local rc=0
  env ${mode:+E2E_AUTH_MODE="$mode"} "$@" PLAYWRIGHT_JUNIT_OUTPUT_FILE="$dir/junit.xml" PLAYWRIGHT_HTML_REPORT="$dir/html" \
    npx playwright test --config "$CFG" --project="$project" --reporter=line,junit || rc=$?
  local counts="n/a"
  if [[ -f "$dir/junit.xml" ]]; then
    counts="$(python3 - "$dir/junit.xml" <<'PY'
import sys,xml.etree.ElementTree as ET
r=ET.parse(sys.argv[1]).getroot()
t=f=s=0
for c in r.iter('testcase'):
    t+=1
    if c.find('failure') is not None or c.find('error') is not None: f+=1
    elif c.find('skipped') is not None: s+=1
print(f"{t-f-s} pass / {f} fail / {s} skip")
PY
)"
  fi
  local verdict="PASS"; [[ $rc -ne 0 ]] && { verdict="FAIL"; FAILS=$((FAILS+1)); }
  ROWS+=("| $project | ${mode:--} | $verdict | $counts |")
}

case "$CMD" in
  pr) run harness ""; run edge-local "" ;;
  local) run features-local-pat local E2E_SIGMA_LOCAL=1 ;;
  live)
    m="${1:-snowflake-oauth}"
    run setup "$m"; run oauth-setup "$m"; run mocked "$m"; run cloud "$m"; run chat-live "$m"; run features "$m"; run live "$m" ;;
  matrix)
    MODES=("$@"); [[ ${#MODES[@]} -eq 0 ]] && MODES=("${ALL_MODES[@]}")
    run setup "${MODES[0]}"
    for m in "${MODES[@]}"; do run oauth-setup "$m"; run auth "$m"; run chat-live "$m"; run features "$m"; done
    first="${MODES[0]}"
    for m in "${MODES[@]}"; do [[ "$m" == snowflake-oauth ]] && first=snowflake-oauth; done
    run oauth-setup "$first"; run mocked "$first"; run cloud "$first"
    [[ " ${MODES[*]} " == *" snowflake-oauth "* ]] && run history snowflake-oauth
    run live "$first"
    [[ -n "${E2E_JUDGE_MODEL:-}" ]] && run live-judge "$first"
    [[ -f apps/sigma/.env.e2e.node ]] && { run oauth-setup node; run node-edge node; }
    run harness ""; run edge-local "" ;;
  *) echo "usage: $0 pr|local|live [mode]|matrix [modes...]" >&2; exit 2 ;;
esac

{
  echo "# Sigma e2e scorecard ($(date -u +%FT%TZ))"; echo
  echo "| project | mode | result | tests |"; echo "|---|---|---|---|"
  printf '%s\n' "${ROWS[@]}"
} > "$SUMMARY"
cat "$SUMMARY"
[[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && cat "$SUMMARY" >> "$GITHUB_STEP_SUMMARY"
[[ $FAILS -eq 0 ]] || { echo "$FAILS run(s) failed"; exit 1; }
