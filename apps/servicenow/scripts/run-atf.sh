#!/usr/bin/env bash
# Run the scoped app's ATF suite through the CI/CD API and wait for the result.
#   run-atf.sh [--suite NAME] [--timeout SECS] [--enable-atf]
# Needs the CI/CD REST API plugin (com.glide.continuousdelivery) and an OAuth application user with
# sn_cicd.sys_ci_automation (admin has it), and sn_atf.runner.enabled + sn_atf.schedule.enabled (off on
# new PDIs; --enable-atf turns both on). Exits non-zero unless every test passed.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
source "$ROOT/scripts/lib/env.sh"
source "$ROOT/scripts/lib/log.sh"
source "$ROOT/apps/servicenow/scripts/lib/sn.sh"

SUITE="Snowflake Agents (Unofficial)"; TIMEOUT=900; ENABLE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --suite) SUITE="${2:?}"; shift 2 ;;
    --timeout) TIMEOUT="${2:?}"; shift 2 ;;
    --enable-atf) ENABLE=1; shift ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ "$TIMEOUT" =~ ^[0-9]+$ ]] || die "--timeout must be seconds"
sn_init
trap sn_cleanup EXIT

# The CI/CD API runs suites as scheduled executions. A new instance disables both test execution and
# scheduled suites, and the platform only allows the second once the first is on.
for prop in sn_atf.runner.enabled sn_atf.schedule.enabled; do
  [[ "$(sn_find sys_properties "name=$prop" value)" == true ]] && continue
  (( ENABLE )) || die "$prop is not true on $SN_BASE, so the CI/CD API cannot run suites. Re-run with --enable-atf to set it."
  sn_set_property "$prop" true
  info "set $prop=true"
done

step "Starting ATF suite \"$SUITE\" on $SN_BASE"
started="$(sn_post "/api/sn_cicd/testsuite/run?test_suite_name=$(sn_q "$SUITE")" '{}')"
progress="$(python3 -I -c 'import json,sys; r=json.load(sys.stdin)["result"]; print(r["links"]["progress"]["id"])' <<<"$started" 2>/dev/null || true)"
[[ -n "$progress" ]] || die "the CI/CD API did not start the suite (is it installed, and does the OAuth user have sn_cicd.sys_ci_automation?)"

deadline=$(( $(date +%s) + TIMEOUT ))
while :; do
  body="$(sn_get "/api/sn_cicd/progress/$progress")"
  read -r status pct results < <(python3 -I -c '
import json, sys
r = json.load(sys.stdin)["result"]
print(r.get("status", ""), r.get("percent_complete", ""), ((r.get("links") or {}).get("results") or {}).get("id", "-"))' <<<"$body")
  info "status $status (${pct:-0}%)"
  case "$status" in 2|3|4) break ;; esac
  (( $(date +%s) < deadline )) || die "suite did not finish within ${TIMEOUT}s (progress id $progress)"
  sleep 10
done
[[ "$results" != - ]] || die "the suite finished with status $status but reported no results"
summary="$(sn_get "/api/sn_cicd/testsuite/results/$results")"
python3 -I -c '
import json, sys
r = json.load(sys.stdin)["result"]
keys = ["test_suite_status", "rolledup_test_success_count", "rolledup_test_failure_count", "rolledup_test_error_count", "rolledup_test_skip_count"]
for k in keys:
    print("  %-30s %s" % (k, r.get(k) or ""))
bad = int(r.get("rolledup_test_failure_count") or 0) + int(r.get("rolledup_test_error_count") or 0)
sys.exit(1 if bad or str(r.get("test_suite_status", "")).lower() not in ("success", "successful") else 0)' <<<"$summary" \
  || die "ATF suite failed (results $results: $SN_BASE/sys_atf_test_suite_result.do?sys_id=$results)"
echo "ok"
