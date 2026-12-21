#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress reach Snowflake as the ServiceNow PAT user (AGENTS_SN_SVC).
#
#   bash apps/servicenow/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--policy NAME]
#     [--nat-cidr CIDR]... [--nat-only] [--service DB.SCHEMA.SVC] [--allow-observed] [--apply] [--replace] [--any-user]
#
# AGENTS_SN_INGRESS_POLICY allows https://www.cloudflare.com/ips-v4, the SPCS NAT CIDRs passed with --nat-cidr, and the
# extra CIDRs already on the policy (a re-run keeps the NAT range). Blocked IPs from LOGIN_HISTORY (390422) and from the
# service log of AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN are printed as candidate /24s and added only with --allow-observed;
# check each is the pool NAT first (docs/spcs-nat.md). The user must be an AGENTS_SN_* user unless --any-user (a
# dedicated test user such as SN_E2E_AGENT). Dry run unless --apply. Account-level policies are never touched.
# Shared implementation: scripts/lib/svc-policy.sh.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/servicenow/.env}"
HOST_PREFIX=AGENTS_SN
POLICY=AGENTS_SN_INGRESS_POLICY
DEFAULT_USER=AGENTS_SN_SVC
POLICY_COMMENT='Cloudflare + SPCS NAT egress for the Agents ServiceNow edge'
DEFAULT_SERVICE=AGENTS_SN_APP_DB.PUBLIC.AGENTS_SN
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
