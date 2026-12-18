// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { buildSecurityHeaders, type SecurityPolicy } from '@snowflake-agents-embed/edge-core/security-headers'

/** The tab is framed by Teams and Outlook and signs in through Entra. Mirrors tab/public/_headers. */
export const TEAMS_TAB_POLICY: SecurityPolicy = {
  frameAncestors:
    'https://teams.microsoft.com https://*.teams.microsoft.com https://outlook.office.com https://*.office.com https://*.cloud.microsoft',
  connectSrc: [
    'https://login.microsoftonline.com',
    'https://*.microsoftonline.com',
    'https://teams.microsoft.com',
    'https://*.teams.microsoft.com',
    'https://*.office.com',
    // Teams JS SDK fetches its validDomains list from here.
    'https://res.cdn.office.net',
  ],
}

export const TEAMS_TAB_SECURITY_HEADERS: Record<string, string> = buildSecurityHeaders(TEAMS_TAB_POLICY)
