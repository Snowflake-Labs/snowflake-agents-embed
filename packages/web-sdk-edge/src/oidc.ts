// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// oidc mode: the page's IdP access token, verified against the issuer's JWKS and passed through to
// Snowflake External OAuth. The JWKS URL comes from WEB_SDK_OIDC_JWKS_URL or from discovery (cached 10 min).
import { validJwksUrl } from './jwt'
import type { WebSdkEdgeEnv } from './origin'

const DISCOVERY_TTL_MS = 600_000
const discovered = new Map<string, { jwksUrl: string; until: number }>()

export function resetOidcCacheForTest(): void {
  discovered.clear()
}

export type JwksLookup = { ok: true; jwksUrl: string } | { ok: false; reason: 'misconfigured' | 'unavailable' }

function issuerUrl(raw: string | undefined): URL | null {
  return validJwksUrl(raw) // same rule: https, or loopback http
}

export async function oidcJwksUrl(env: WebSdkEdgeEnv, nowMs = Date.now()): Promise<JwksLookup> {
  const issuer = env.WEB_SDK_OIDC_ISSUER?.trim()
  if (!issuer || !issuerUrl(issuer) || !env.WEB_SDK_OIDC_AUDIENCE?.trim()) return { ok: false, reason: 'misconfigured' }
  const explicit = env.WEB_SDK_OIDC_JWKS_URL?.trim()
  if (explicit) return validJwksUrl(explicit) ? { ok: true, jwksUrl: explicit } : { ok: false, reason: 'misconfigured' }

  const hit = discovered.get(issuer)
  if (hit && hit.until > nowMs) return { ok: true, jwksUrl: hit.jwksUrl }
  let doc: { issuer?: unknown; jwks_uri?: unknown }
  try {
    const res = await fetch(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return { ok: false, reason: 'unavailable' }
    doc = (await res.json()) as typeof doc
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
  // The document must name this issuer, or a token from another issuer could be checked against it.
  if (doc.issuer !== issuer || typeof doc.jwks_uri !== 'string' || !validJwksUrl(doc.jwks_uri)) {
    return { ok: false, reason: 'misconfigured' }
  }
  discovered.set(issuer, { jwksUrl: doc.jwks_uri, until: nowMs + DISCOVERY_TTL_MS })
  return { ok: true, jwksUrl: doc.jwks_uri }
}
