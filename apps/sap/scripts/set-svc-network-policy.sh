#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress and the SPCS NAT reach Snowflake as the SAP PAT user.
#
#   bash apps/sap/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--nat-cidr CIDR]...
#     [--allow-observed] [--nat-only] [--service DB.SCHEMA.SVC] [--policy NAME] [--apply] [--replace] [--any-user]
#
# Sets AGENTS_SAP_INGRESS_POLICY on AGENTS_SAP_SVC (never on SNOWFLAKE_USER from .env; another user must start with
# AGENTS_SAP_ unless --any-user). The list is Cloudflare's published IPv4 ranges, the SPCS NAT CIDRs you pass with
# --nat-cidr, and the extras already on the policy, so a re-run keeps the NAT range. Blocked IPs from LOGIN_HISTORY (390422)
# and from the service log are printed as candidate /24s; --allow-observed adds them (check each is the pool NAT first:
# docs/spcs-nat.md). Dry run unless --apply. Account-level policies are never touched. snow uses -c, else
# SNOWFLAKE_CONNECTION from .env (the SAP service may live in another account than your other hosts).
# The implementation is scripts/lib/svc-policy.sh (shared by every host).
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/sap/.env}"
# shellcheck disable=SC2034  # read by svc_policy_main
HOST_PREFIX=AGENTS_SAP
POLICY=AGENTS_SAP_INGRESS_POLICY
DEFAULT_USER=AGENTS_SAP_SVC
DEFAULT_SERVICE=AGENTS_SAP_APP_DB.PUBLIC.AGENTS_SAP
POLICY_COMMENT='Cloudflare + SPCS NAT egress for the Agents SAP edge'
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
