// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import {
  buildSecurityHeaders,
  setSecurityHeaders,
  validSources,
} from '@snowflake-agents-embed/edge-core/security-headers'

const DEFAULT_ANCESTORS = 'https://*.online.tableau.com'

// Tableau Desktop hosts extensions in a Qt WebEngine view whose ancestor origin no frame-ancestors source can
// match. A page cannot set its visitor's User-Agent, so exempting it does not let a browser page frame the edge.
const TABLEAU_DESKTOP_UA = /^Tableau Desktop \d+\.\d+\.\d+\.\d+;.* QtWebEngine\/\d/

/** Returns the validated list, or the default when unset/invalid so a typo can never widen the policy. */
export function validFrameAncestors(value: string | undefined): string {
  return validSources(value, DEFAULT_ANCESTORS)
}

export function isTableauDesktop(userAgent: string | null | undefined): boolean {
  return TABLEAU_DESKTOP_UA.test(userAgent ?? '')
}

export function tableauCsp(frameAncestors = DEFAULT_ANCESTORS, userAgent?: string | null): Record<string, string> {
  return buildSecurityHeaders(
    { frameAncestors: isTableauDesktop(userAgent) ? null : validFrameAncestors(frameAncestors) },
    { varyUserAgent: true },
  )
}

/** Sets the CSP headers, appending to any Vary the response already has (CORS sets Vary: Origin). */
export const setCspHeaders = setSecurityHeaders
