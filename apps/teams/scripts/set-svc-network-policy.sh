#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# set-svc-network-policy.sh — let the edge (Cloudflare egress) and the service (SPCS NAT) reach Snowflake as the
# service PAT user.
#
#   bash apps/teams/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--nat-cidr CIDR]...
#        [--allow-observed] [--apply] [--replace]
#
# The edge Worker calls the SPCS ingress with the PAT from Cloudflare IPs; the container then calls Snowflake from
# the compute pool's public NAT. If the PAT user falls under a policy that lists neither, calls fail with
# "IP/Token <ip> is not allowed to access Snowflake" (390422). This creates the user-level policy
# AGENTS_TEAMS_INGRESS_POLICY from https://www.cloudflare.com/ips-v4 plus each --nat-cidr (the pool NAT /24, see
# docs/spcs-nat.md) and attaches it to AGENTS_TEAMS_SVC (or --user, which must be an AGENTS_TEAMS_* user).
# Re-running refreshes the Cloudflare list and keeps the NAT ranges already on the policy. Blocked IPs from
# LOGIN_HISTORY and the service log are printed as candidates and added only with --allow-observed.
#
# Prints the SQL by default; --apply runs it. A user that already has a different user-level policy is
# left alone unless --replace. Account-level policies are never touched. Applies to NETWORK_MODE public
# and hybrid; in privatelink see docs/teams/teams-private-connectivity.md section 7.4.
# Shared implementation: scripts/lib/svc-policy.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/teams/.env}"
HOST_PREFIX=AGENTS_TEAMS
POLICY=AGENTS_TEAMS_INGRESS_POLICY
DEFAULT_USER=AGENTS_TEAMS_SVC
DEFAULT_SERVICE=AGENTS_TEAMS_APP_DB.PUBLIC.AGENTS_TEAMS
POLICY_COMMENT='Cloudflare + SPCS NAT egress for the Agents Teams edge'
for a in "$@"; do
  [[ "$a" == -h || "$a" == --help ]] && { sed -n '4,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }
done
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
