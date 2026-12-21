#!/usr/bin/env bash
# set-svc-network-policy.sh — the network policy on a Jira service user. Dry run unless --apply.
#
#   bash apps/jira/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--policy NAME]
#     [--nat-cidr CIDR]... [--nat-only] [--allow-observed] [--apply] [--replace] [--any-user]
#   bash apps/jira/scripts/set-svc-network-policy.sh --portal --nat-cidr CIDR [--apply]
#
# Default: AGENTS_JIRA_INGRESS_POLICY on AGENTS_JIRA_SVC (the SPCS_PAT user): Cloudflare IPv4 (the edge calls the
# ingress from there) plus the compute pool's NAT /24 (--nat-cidr; the container calls Cortex from there).
# --portal is short for --policy AGENTS_JIRA_PORTAL_POLICY --user AGENTS_JIRA_PORTAL_SVC --nat-only: the portal user
# signs in from the container only, so its policy lists the NAT range and nothing else.
# Blocked IPs (390422 rows for the user, refusals in the AGENTS_JIRA service log) are printed as candidate /24s and
# added only with --allow-observed (docs/spcs-nat.md). A user outside AGENTS_JIRA_* is refused unless --any-user, and
# a user's different policy is left alone unless --replace. Account-level policies are never touched.
# The work is scripts/lib/svc-policy.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/jira/.env}"
HOST_PREFIX="AGENTS_JIRA"
POLICY="AGENTS_JIRA_INGRESS_POLICY"
DEFAULT_USER="AGENTS_JIRA_SVC"
POLICY_COMMENT="Cloudflare + SPCS NAT egress for the Agents Jira edge"
DEFAULT_SERVICE="AGENTS_JIRA_APP_DB.PUBLIC.AGENTS_JIRA"
args=()
for a in "$@"; do
  case "$a" in
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    --portal)
      POLICY="AGENTS_JIRA_PORTAL_POLICY"; DEFAULT_USER="AGENTS_JIRA_PORTAL_SVC"
      POLICY_COMMENT="SPCS NAT egress for the Agents Jira portal user (key-pair from the container)"
      args+=(--nat-only) ;;
    *) args+=("$a") ;;
  esac
done
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main ${args[@]+"${args[@]}"}
