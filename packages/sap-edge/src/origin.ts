// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The SAP edge env and its parent allowlist. The SPA is served by this edge at /embed/, so /session and
// /api are same-origin calls; ALLOWED_ORIGIN lists the SAP origins (Fiori launchpad, Work Zone, GUI bridge
// page) that may frame it. Each is a bare https origin with its port, never * or null. localhost only
// with SAP_ALLOW_LOCALHOST_ORIGIN=1.
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'

export type SapAuthMode = 'external-oauth' | 'keypair-service' | 'pat' | 'local-pat'

export interface SapEdgeEnv extends SpcsProxyEnv {
  /** `external-oauth` (default), `keypair-service`, `pat` or `local-pat`. */
  SAP_AUTH_MODE?: string
  /** Comma-separated SAP origins that may frame /embed/ and mint a session. */
  ALLOWED_ORIGIN?: string
  /** Optional frame-ancestors override (space-separated sources); defaults to ALLOWED_ORIGIN. */
  SAP_FRAME_ANCESTORS?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 parent origins. */
  SAP_ALLOW_LOCALHOST_ORIGIN?: string
  /** Sent upstream as X-Agents-Session, in the service modes only. */
  SAP_SHARED_SECRET?: string
  /**
   * external-oauth: JSON object keyed by the ABAP JWT `iss` (for example `sap:S4H/100`):
   * `{ "sap:S4H/100": { "keys": [{ "kid": "k1", "publicKey": "<SPKI PEM>" }] } }`. More than one key allows rotation.
   */
  SAP_JWT_ISSUERS?: string
  /** `aud` of the ABAP JWT; normally the edge origin. */
  SAP_JWT_AUDIENCE?: string
  /** JSON `{ "<SID>/<client>/<BNAME>": "<Snowflake LOGIN_NAME>" }`; wins over the email claim. */
  SAP_USER_MAP?: string
  /** `1`: a user with no map entry falls back to the email claim of the ABAP JWT (still fail closed without one). */
  SAP_MAP_EMAIL?: string
  /** external-oauth: the edge's own External OAuth issuer (Snowflake trusts its JWKS). */
  SAP_OAUTH_ISSUER?: string
  SAP_OAUTH_AUDIENCE?: string
  SAP_OAUTH_ROLE?: string
  SAP_OAUTH_KEY_ID?: string
  SAP_OAUTH_PRIVATE_KEY?: string
  SAP_OAUTH_PREVIOUS_KEY_ID?: string
  SAP_OAUTH_PREVIOUS_PRIVATE_KEY?: string
  /** Work Zone: JWKS (`{"keys":[...]}`) of the XSUAA identity zone, pinned as static JSON. */
  SAP_XSUAA_JWKS?: string
  /** Work Zone: exact `iss` of the XSUAA tokens (https://<subdomain>.authentication.<region>.hana.ondemand.com/oauth/token). */
  SAP_XSUAA_ISSUER?: string
  /** Work Zone: the app's XSUAA client id (or xsappname) that must appear in the token `aud`. */
  SAP_XSUAA_AUDIENCE?: string
  /** Work Zone: optional scope the token must carry, for example `sfagents!t123.User`. */
  SAP_XSUAA_SCOPE?: string
  /** Key for the X-Edge-Session handle minted by /session/*. */
  EDGE_SESSION_SECRET?: string
}

const MODES: readonly SapAuthMode[] = ['external-oauth', 'keypair-service', 'pat', 'local-pat']

/** The configured mode, or null when the value is unknown (every mint then fails closed). */
export function authMode(env: Pick<SapEdgeEnv, 'SAP_AUTH_MODE'>): SapAuthMode | null {
  const raw = env.SAP_AUTH_MODE?.trim() || 'external-oauth'
  return MODES.includes(raw as SapAuthMode) ? (raw as SapAuthMode) : null
}

export function isUserTokenMode(mode: SapAuthMode | null): mode is 'external-oauth' {
  return mode === 'external-oauth'
}

export function isServiceMode(mode: SapAuthMode | null): mode is 'keypair-service' | 'pat' | 'local-pat' {
  return mode === 'pat' || mode === 'local-pat' || mode === 'keypair-service'
}

export function configuredParentOrigins(env: Pick<SapEdgeEnv, 'ALLOWED_ORIGIN'>): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((v) => normalizeOrigin(v.trim()))
    .filter((v): v is string => v !== null)
}

export function isLocalhostOrigin(origin: string): boolean {
  try {
    const u = new URL(origin)
    return (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.origin === origin
  } catch {
    return false
  }
}

/** True when `origin` may frame the chat and own a session. The edge's own origin is not a parent. */
export function isParentOrigin(origin: string | null | undefined, env: SapEdgeEnv): origin is string {
  if (!origin || origin === 'null') return false
  if (configuredParentOrigins(env).includes(origin)) return true
  return env.SAP_ALLOW_LOCALHOST_ORIGIN === '1' && isLocalhostOrigin(origin)
}

/**
 * A browser call from a page on this edge: Origin is ours and Sec-Fetch-Site (browser-set, unforgeable by
 * page scripts) agrees. `strict` (the mint routes) also requires Sec-Fetch-Site to be present.
 */
export function isSameOriginCall(request: Request, url: URL, strict = false): boolean {
  const origin = request.headers.get('Origin')
  const site = request.headers.get('Sec-Fetch-Site')
  if (site === null && strict) return false
  if (origin) return origin === url.origin && (site === null || site === 'same-origin')
  // Browsers omit Origin on same-origin GET/HEAD.
  return (request.method === 'GET' || request.method === 'HEAD') && site === 'same-origin'
}
