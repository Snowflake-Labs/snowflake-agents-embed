// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Salesforce edge env and its origin allowlist: this edge, ALLOWED_ORIGIN (comma-separated bare
// https origins; the Visualforce origin of the org) and localhost when SALESFORCE_ALLOW_LOCALHOST_ORIGIN=1 (dev only).
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'

export interface SalesforceEdgeEnv extends SpcsProxyEnv {
  /** `external-oauth` (default), `pat`, `keypair-service` or `local-pat`. */
  SALESFORCE_AUTH_MODE?: string
  /** Sent upstream as X-Agents-Session, in the service modes only. */
  SALESFORCE_SHARED_SECRET?: string
  /** PEM (SPKI) public key of the org certificate that signs the Apex JWT. */
  SALESFORCE_JWT_PUBLIC_KEY?: string
  SALESFORCE_JWT_ISSUER?: string
  SALESFORCE_JWT_AUDIENCE?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 origins. */
  SALESFORCE_ALLOW_LOCALHOST_ORIGIN?: string
  /** The Visualforce origin may frame nothing; the edge serves no pages. Reserved for the CSP. */
  /** Key for the X-Edge-Session handle minted by /session/*. */
  EDGE_SESSION_SECRET?: string
}

export function configuredOrigins(env: Pick<SalesforceEdgeEnv, 'ALLOWED_ORIGIN'>): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((v) => normalizeOrigin(v.trim()))
    .filter((v): v is string => v !== null)
}

export function isAllowedOrigin(origin: string, requestUrl: URL, env: SalesforceEdgeEnv): boolean {
  if (origin === 'null') return false
  if (origin === requestUrl.origin) return true
  if (configuredOrigins(env).includes(origin)) return true
  if (env.SALESFORCE_ALLOW_LOCALHOST_ORIGIN !== '1') return false
  try {
    const u = new URL(origin)
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.origin === origin
  } catch {
    return false
  }
}

export function isOAuthMode(mode: string | undefined): boolean {
  return !mode || mode === 'external-oauth'
}

export function isServiceMode(mode: string | undefined): boolean {
  return mode === 'pat' || mode === 'local-pat' || mode === 'keypair-service'
}
