#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress and the SPCS NAT reach Snowflake as the Tableau PAT user.
#
#   bash apps/tableau/scripts/set-svc-network-policy.sh [-c <conn>] [--user NAME] [--policy NAME]
#     [--nat-cidr CIDR]... [--nat-only] [--service DB.SCHEMA.SVC] [--allow-observed] [--apply] [--replace] [--any-user]
#
# Builds AGENTS_TABLEAU_INGRESS_POLICY from https://www.cloudflare.com/ips-v4, the SPCS NAT CIDRs you pass with
# --nat-cidr and the extras already on the policy, and sets it on AGENTS_TABLEAU_SVC (never SNOWFLAKE_USER from .env;
# a user outside AGENTS_TABLEAU_* needs --any-user). Blocked IPs from LOGIN_HISTORY (390422) and the service log are
# printed as candidate /24s; see docs/spcs-nat.md before adding one. Dry run unless --apply; account-level policies
# are never touched. The logic is scripts/lib/svc-policy.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/tableau/.env}"
HOST_PREFIX="AGENTS_TABLEAU"
POLICY="AGENTS_TABLEAU_INGRESS_POLICY"
DEFAULT_USER="AGENTS_TABLEAU_SVC"
DEFAULT_SERVICE="AGENTS_TABLEAU_APP_DB.PUBLIC.AGENTS_TABLEAU"
POLICY_COMMENT="Cloudflare + SPCS NAT egress for the Agents Tableau edge"
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
