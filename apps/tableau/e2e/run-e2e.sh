#!/usr/bin/env bash
# Tableau e2e runner. Writes junit per project/mode and results/summary.md (feature x mode scorecard).
#   run-e2e.sh pr                      harness + edge-local (no creds)
#   run-e2e.sh cloud [mode]            setup, oauth-setup, mocked, chat-cloud, cloud under one mode (default snowflake-oauth)
#   run-e2e.sh matrix [modes...]       auth x modes, then mocked/chat-cloud/cloud/history/live/node-edge
# Needs: apps/tableau/.env.test and .env.e2e.<mode> overlays (sync-env.sh, e2e-stack.sh up, publish-e2e.sh).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
CFG="apps/tableau/e2e/playwright.config.ts"
OUT="${E2E_RESULTS_DIR:-$ROOT/apps/tableau/e2e/results}"
SUMMARY="$OUT/summary.md"
CMD="${1:-}"; shift || true
ALL_MODES=(snowflake-oauth external-oauth keypair-service pat)
FAILS=0
SETUP_FAILED=0
mkdir -p "$OUT/runs"
ROWS=()

run() { # project mode [extra env k=v ...]
  local project="$1" mode="$2"; shift 2
  local tag="${project}-${mode:-none}" dir="$OUT/runs/${project}-${mode:-none}"
  rm -rf "$dir"; mkdir -p "$dir"
  echo "== $project (${mode:-no mode})"
  # Every cloud project depends on setup, which signs in to Tableau Cloud again: after one failed sign-in, more
  # attempts only lock the account ("You have tried logging in too many times"). Skip the rest of the run.
  if (( SETUP_FAILED )) && [[ "$project" != harness && "$project" != edge-local && "$project" != features-local-pat ]]; then
    echo "  skipped: setup (Tableau Cloud sign-in) failed earlier in this run"
    ROWS+=("| $project | ${mode:--} | SKIP | setup failed |")
    FAILS=$((FAILS+1))
    return 0
  fi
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
  [[ "$project" == setup && $rc -ne 0 ]] && SETUP_FAILED=1
  ROWS+=("| $project | ${mode:--} | $verdict | $counts |")
}

case "$CMD" in
  pr) run harness ""; run edge-local "" ;;
  cloud)
    m="${1:-snowflake-oauth}"
    run setup "$m"; run oauth-setup "$m"; run mocked "$m"; run chat-cloud "$m"; run features "$m"; run cloud "$m" ;;
  local) run features-local-pat local E2E_TABLEAU_LOCAL=1 ;;
  matrix)
    MODES=("$@"); [[ ${#MODES[@]} -eq 0 ]] && MODES=("${ALL_MODES[@]}")
    run setup "${MODES[0]}"
    for m in "${MODES[@]}"; do run oauth-setup "$m"; run auth "$m"; run cloud "$m"; run chat-cloud "$m"; run features "$m"; done
    first="${MODES[0]}"
    for m in "${MODES[@]}"; do [[ "$m" == snowflake-oauth ]] && first=snowflake-oauth; done
    run oauth-setup "$first"; run mocked "$first"
    [[ " ${MODES[*]} " == *" snowflake-oauth "* ]] && run history snowflake-oauth
    run live "$first"
    [[ -n "${E2E_JUDGE_MODEL:-}" ]] && run live-judge "$first"
    [[ -f apps/tableau/.env.e2e.node ]] && { run oauth-setup node; run node-edge node; }
    run harness ""; run edge-local "" ;;
  *) echo "usage: $0 pr|local|cloud [mode]|matrix [modes...]" >&2; exit 2 ;;
esac

{
  echo "# Tableau e2e scorecard ($(date -u +%FT%TZ))"; echo
  echo "| project | mode | result | tests |"; echo "|---|---|---|---|"
  printf '%s\n' "${ROWS[@]}"
} > "$SUMMARY"
cat "$SUMMARY"
[[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && cat "$SUMMARY" >> "$GITHUB_STEP_SUMMARY"
[[ $FAILS -eq 0 ]] || { echo "$FAILS run(s) failed"; exit 1; }
