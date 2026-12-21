// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The tab's page headers, for the topology where the SPCS server serves the tab itself. Kept as
// a literal so the server takes no edge dependency; a test pins it to tab/public/_headers.
// X-Frame-Options is deliberately absent: the tab is framed by Teams, so framing is restricted
// with CSP frame-ancestors instead.
export const TAB_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': [
    'frame-ancestors https://teams.microsoft.com https://*.teams.microsoft.com https://outlook.office.com https://*.office.com https://*.cloud.microsoft',
    "default-src 'self'",
    "script-src 'self'",
    "connect-src 'self' https://login.microsoftonline.com https://*.microsoftonline.com https://teams.microsoft.com https://*.teams.microsoft.com https://*.office.com https://res.cdn.office.net",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
}
