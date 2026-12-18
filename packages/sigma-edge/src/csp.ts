// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import {
  buildSecurityHeaders,
  setSecurityHeaders,
  validSources,
} from '@snowflake-agents-embed/edge-core/security-headers'

const DEFAULT_ANCESTORS = 'https://app.sigmacomputing.com https://*.sigmacomputing.com'

/** Returns the validated list, or the default when unset/invalid so a typo can never widen the policy. */
export function validFrameAncestors(value: string | undefined): string {
  return validSources(value, DEFAULT_ANCESTORS)
}

export function sigmaCsp(frameAncestors = DEFAULT_ANCESTORS): Record<string, string> {
  return buildSecurityHeaders({ frameAncestors: validFrameAncestors(frameAncestors) })
}

/** Sets the CSP headers, appending to any Vary the response already has (CORS sets Vary: Origin). */
export const setCspHeaders = setSecurityHeaders
