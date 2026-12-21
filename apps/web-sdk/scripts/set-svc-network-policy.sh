#!/usr/bin/env bash
# set-svc-network-policy.sh — let Cloudflare egress reach Snowflake as the web-sdk service PAT user (AGENTS_WEBSDK_SVC).
#
#   bash apps/web-sdk/scripts/set-svc-network-policy.sh [-c <snow connection>] [--user NAME] [--policy NAME]
#     [--nat-cidr CIDR]... [--nat-only] [--service DB.SCHEMA.SVC] [--allow-observed] [--apply] [--replace] [--any-user]
#
# AGENTS_WEBSDK_INGRESS_POLICY allows https://www.cloudflare.com/ips-v4, the SPCS NAT CIDRs passed with --nat-cidr, and
# the extra CIDRs already on the policy (a re-run keeps the NAT range). Blocked IPs from LOGIN_HISTORY (390422) and from
# the service log of AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK (in embedder-jwt the container's NAT shows up only there)
# are printed as candidate /24s and added only with --allow-observed; check each is the pool NAT first
# (docs/spcs-nat.md). The user must be an AGENTS_WEBSDK_* user (such as a demo or test user) unless --any-user. Dry run
# unless --apply. Account-level policies are never touched.
# Shared implementation: scripts/lib/svc-policy.sh.
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/apps/web-sdk/.env}"
HOST_PREFIX=AGENTS_WEBSDK
POLICY=AGENTS_WEBSDK_INGRESS_POLICY
DEFAULT_USER=AGENTS_WEBSDK_SVC
POLICY_COMMENT='Cloudflare + SPCS NAT egress for the Agents web-sdk edge'
DEFAULT_SERVICE=AGENTS_WEBSDK_APP_DB.PUBLIC.AGENTS_WEBSDK
# shellcheck source=../../../scripts/lib/svc-policy.sh
source "$ROOT/scripts/lib/svc-policy.sh"
svc_policy_main "$@"
