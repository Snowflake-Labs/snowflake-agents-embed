// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0

/**
 * A host's page policy. X-Frame-Options is deliberately never set: every host page is framed
 * by its host app, so framing is restricted with CSP frame-ancestors instead.
 */
export interface SecurityPolicy {
  /** CSP frame-ancestors sources, or null to omit the directive. */
  frameAncestors: string | null
  /** CSP connect-src sources beyond 'self'. */
  connectSrc?: readonly string[]
}

export interface BuildSecurityHeadersOptions {
  /** Add Vary: User-Agent, for a policy that depends on the caller's User-Agent. */
  varyUserAgent?: boolean
}

const SOURCE = /^(https:\/\/(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?|'self'|'none')$/i

/**
 * Validates a space-separated CSP source list: https hosts (optionally wildcarded or with a
 * port), 'self' or 'none'. Returns the fallback when unset or when any part is invalid, so a
 * typo can never widen the policy.
 */
export function validSources(value: string | undefined, fallback: string): string {
  const parts = (value ?? '').trim().split(/\s+/).filter(Boolean)
  return parts.length > 0 && parts.every((p) => SOURCE.test(p)) ? parts.join(' ') : fallback
}

export function buildSecurityHeaders(
  policy: SecurityPolicy,
  opts: BuildSecurityHeadersOptions = {},
): Record<string, string> {
  // default-src closes every fetch directive not listed. img-src matters most: agent markdown is
  // untrusted, and a remote image would be a zero-click exfiltration channel (chat-core also
  // refuses to render one). style-src keeps 'unsafe-inline' for the style elements chart and map
  // libraries inject; fonts are bundled.
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    ["connect-src 'self'", ...(policy.connectSrc ?? [])].join(' '),
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
  ]
  if (policy.frameAncestors) directives.unshift(`frame-ancestors ${policy.frameAncestors}`)
  return {
    'Content-Security-Policy': directives.join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    ...(opts.varyUserAgent ? { Vary: 'User-Agent' } : {}),
  }
}

/** Sets the headers, appending to any Vary the response already has (CORS sets Vary: Origin). */
export function setSecurityHeaders(headers: Headers, values: Record<string, string>): void {
  for (const [k, v] of Object.entries(values)) {
    if (k.toLowerCase() === 'vary') headers.append(k, v)
    else headers.set(k, v)
  }
}
