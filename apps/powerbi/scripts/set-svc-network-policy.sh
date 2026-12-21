#!/usr/bin/env bash
# Let the edge (Cloudflare egress) and the service (SPCS NAT) reach Snowflake as the service PAT user.
#   bash apps/powerbi/scripts/set-svc-network-policy.sh [-c <conn>] [--user NAME] [--nat-cidr CIDR]...
#        [--nat-only] [--allow-observed] [--apply] [--replace]
# Creates the user-level policy AGENTS_POWERBI_INGRESS_POLICY from https://www.cloudflare.com/ips-v4 plus each
# --nat-cidr (the compute pool's NAT /24, see docs/spcs-nat.md) and attaches it to AGENTS_POWERBI_SVC (or --user,
# which must be an AGENTS_POWERBI_* user). Without it the PAT user falls under the account policy, and the edge or
# the Cortex hop fails with 390422. A self-hosted Node edge: --nat-only with --nat-cidr for the edge's egress and the
# pool NAT. Re-runs keep the NAT ranges already on the policy; blocked IPs from LOGIN_HISTORY and the service log
# are printed as candidates and added only with --allow-observed. Dry run unless --apply; a user that already has
# another user-level policy is left alone unless --replace; account policies are never touched.
# Shared implementation: scripts/lib/svc-policy.sh.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/powerbi/.env}"
HOST_PREFIX=AGENTS_POWERBI
POLICY=AGENTS_POWERBI_INGRESS_POLICY
DEFAULT_USER=AGENTS_POWERBI_SVC
DEFAULT_SERVICE=AGENTS_POWERBI_DB.PUBLIC.AGENTS_POWERBI
POLICY_COMMENT='Cloudflare + SPCS NAT egress for the Agents Power BI edge'
for a in "$@"; do
  [[ "$a" == -h || "$a" == --help ]] && { sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }
done
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
