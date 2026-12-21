#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Names of every object the Jira install owns, in one place so the deploy scripts and teardown.sh can never
# disagree. bootstrap-snowflake.sql and service_spec.yml spell the same names; tests/dry-run.sh checks them.
# Source this file; it sets no shell options.
# shellcheck disable=SC2034  # read by the scripts that source this file

JIRA_DB=AGENTS_JIRA_APP_DB
JIRA_SERVICE="${JIRA_DB}.PUBLIC.AGENTS_JIRA"
JIRA_POOL=AGENTS_JIRA_APP_POOL
JIRA_EAI=AGENTS_JIRA_EAI
JIRA_IMAGE=agents-jira-app
JIRA_OAUTH_INT=JIRA_EDGE_OAUTH
JIRA_USER_ROLE=AGENTS_JIRA_USER
JIRA_PORTAL_ROLE=AGENTS_JIRA_PORTAL
JIRA_SVC_USER=AGENTS_JIRA_SVC
JIRA_PORTAL_USER=AGENTS_JIRA_PORTAL_SVC
JIRA_PAT_NAME=AGENTS_JIRA_INGRESS_PAT
JIRA_INGRESS_POLICY=AGENTS_JIRA_INGRESS_POLICY
JIRA_PORTAL_POLICY=AGENTS_JIRA_PORTAL_POLICY
JIRA_WORKER_DEFAULT=agents-embed-jira
# Users a teardown may unset those policies from (scripts/lib/policy-detach.sh): the service users and the e2e users
# (AGENTS_JIRA_E2E_*). A user whose own policy is a different one is never touched.
JIRA_POLICY_USER_PREFIXES="AGENTS_JIRA_"

# Jira project keys a teardown may delete: only these prefixes, on a sandbox site. The env cannot widen them.
JIRA_E2E_PREFIXES="SFAGT SFJSM"
# Long-lived projects on the sandbox that no script may touch, whatever their key looks like.
JIRA_PROTECTED_PROJECTS="SAM1 SMS"

# Every jira-action write-back kind (WRITEBACK_KINDS in packages/jira-server/src/config.ts).
JIRA_WRITEBACK_KINDS_ALL="addComment,updateFields,createIssue,linkIssues,transitionIssue,openIssue,searchJql"
