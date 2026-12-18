// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Forge module keys in apps/jira/forge/manifest.template.yml. The FIT names the module that invoked
// the remote, signed by Forge, so the edge decides the surface from it, never from the request body.

/** The JSM customer portal module: always a portal session. */
export const PORTAL_MODULE = 'snowflake-agents-portal'
/** The comment trigger: the only module allowed on /api/jira/events. */
export const TRIGGER_MODULE = 'snowflake-agents-comments'
/** Modules used by licensed Jira users inside Jira; they may mint a full (non-portal) session. */
export const UI_MODULES: ReadonlySet<string> = new Set([
  'snowflake-agents-issue-panel',
  'snowflake-agents-issue-context',
  'snowflake-agents-global-page',
  'snowflake-agents-project-page',
  'snowflake-agents-gadget',
])
