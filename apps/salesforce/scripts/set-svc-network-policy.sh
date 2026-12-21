#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress and the SPCS NAT reach Snowflake as the Salesforce PAT user.
#
#   bash apps/salesforce/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--nat-cidr CIDR]...
#     [--allow-observed] [--nat-only] [--service DB.SCHEMA.SVC] [--policy NAME] [--apply] [--replace] [--any-user]
#
# Sets AGENTS_SFDC_INGRESS_POLICY on AGENTS_SFDC_SVC (never on SNOWFLAKE_USER from .env; another user must start with
# AGENTS_SFDC_ unless --any-user). The list is Cloudflare's published IPv4 ranges, the SPCS NAT CIDRs you pass with
# --nat-cidr, and the extras already on the policy, so a re-run keeps the NAT range. Blocked IPs from LOGIN_HISTORY (390422)
# and from the service log are printed as candidate /24s; --allow-observed adds them (check each is the pool NAT first:
# docs/spcs-nat.md). Dry run unless --apply. Account-level policies are never touched.
# The implementation is scripts/lib/svc-policy.sh (shared by every host).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/salesforce/.env}"
# shellcheck disable=SC2034  # read by svc_policy_main
HOST_PREFIX=AGENTS_SFDC
POLICY=AGENTS_SFDC_INGRESS_POLICY
DEFAULT_USER=AGENTS_SFDC_SVC
DEFAULT_SERVICE=AGENTS_SFDC_APP_DB.PUBLIC.AGENTS_SFDC
POLICY_COMMENT='Cloudflare + SPCS NAT egress for the Agents Salesforce edge'
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
