#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress and the compute pool NAT reach Snowflake as the Slack service user
# (AGENTS_SLACK_SVC, the SPCS_PAT user; --user overrides). Dry run unless --apply.
#
#   bash apps/slack/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--policy NAME]
#     [--nat-cidr CIDR]... [--nat-only] [--allow-observed] [--apply] [--replace] [--any-user]
#
# AGENTS_SLACK_INGRESS_POLICY lists Cloudflare IPv4 (the edge calls the ingress from there), the pool NAT /24
# (--nat-cidr; the container calls Cortex from there) and extra CIDRs already on the policy, so a re-run does not drop
# the NAT range. Blocked IPs (390422 rows for the user, refusals in the AGENTS_SLACK service log) are printed as
# candidate /24s and added only with --allow-observed (docs/spcs-nat.md). A user outside AGENTS_SLACK_* is refused
# unless --any-user, and a user's different policy is left alone unless --replace. Account-level policies are never
# touched. SNOWFLAKE_USER in .env (the keypair-service user) is not the default. The work is scripts/lib/svc-policy.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/slack/.env}"
HOST_PREFIX="AGENTS_SLACK"
POLICY="AGENTS_SLACK_INGRESS_POLICY"
DEFAULT_USER="AGENTS_SLACK_SVC"
POLICY_COMMENT="Cloudflare + SPCS NAT egress for the Agents Slack edge"
DEFAULT_SERVICE="AGENTS_SLACK_APP_DB.PUBLIC.AGENTS_SLACK"
case "${1:-}" in -h|--help) sed -n '2,14p' "$0"; exit 0 ;; esac
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
