// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The web-sdk edge env and its embed allowlist. The SPA is served by this edge at /embed/, so /session
// and /api are same-origin calls; ALLOWED_EMBED_ORIGINS lists the pages that may frame it. Each is a bare
// https origin, never * or null. http://localhost and 127.0.0.1 only with WEB_SDK_ALLOW_LOCALHOST_ORIGIN=1.
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'

export type WebSdkAuthMode = 'embedder-jwt' | 'oidc' | 'keypair-service' | 'pat' | 'local-pat'

export interface WebSdkEdgeEnv extends SpcsProxyEnv {
  /** `embedder-jwt` (default), `oidc`, `pat`, `keypair-service` or `local-pat`. */
  WEB_SDK_AUTH_MODE?: string
  /** Comma-separated parent origins that may frame /embed/ and mint a session. */
  ALLOWED_EMBED_ORIGINS?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 parent origins. */
  WEB_SDK_ALLOW_LOCALHOST_ORIGIN?: string
  /** Sent upstream as X-Agents-Session, in the service modes only. */
  WEB_SDK_SHARED_SECRET?: string
  /** embedder-jwt: a PEM (SPKI) public key, or a JWKS URL. */
  WEB_SDK_JWT_PUBLIC_KEY?: string
  WEB_SDK_JWT_JWKS_URL?: string
  WEB_SDK_JWT_ISSUER?: string
  WEB_SDK_JWT_AUDIENCE?: string
  /** Longest accepted exp - iat, seconds. Default 900, capped at 3600. */
  WEB_SDK_JWT_MAX_TTL_S?: string
  /** oidc: the IdP issuer; the JWKS comes from discovery unless WEB_SDK_OIDC_JWKS_URL is set. */
  WEB_SDK_OIDC_ISSUER?: string
  WEB_SDK_OIDC_AUDIENCE?: string
  WEB_SDK_OIDC_JWKS_URL?: string
  /** JSON tenant map (role, agents, origins); see tenants.ts. */
  WEB_SDK_TENANTS?: string
  /** Token claim naming the tenant. Default `tenant`. */
  WEB_SDK_TENANT_CLAIM?: string
  /** Key for the X-Edge-Session handle minted by /session/*. */
  EDGE_SESSION_SECRET?: string
}

const MODES: readonly WebSdkAuthMode[] = ['embedder-jwt', 'oidc', 'keypair-service', 'pat', 'local-pat']

/** The configured mode, or null when the value is unknown (every mint then fails closed). */
export function authMode(env: Pick<WebSdkEdgeEnv, 'WEB_SDK_AUTH_MODE'>): WebSdkAuthMode | null {
  const raw = env.WEB_SDK_AUTH_MODE?.trim() || 'embedder-jwt'
  return MODES.includes(raw as WebSdkAuthMode) ? (raw as WebSdkAuthMode) : null
}

export function isUserTokenMode(mode: WebSdkAuthMode | null): mode is 'embedder-jwt' | 'oidc' {
  return mode === 'embedder-jwt' || mode === 'oidc'
}

export function isServiceMode(mode: WebSdkAuthMode | null): mode is 'keypair-service' | 'pat' | 'local-pat' {
  return mode === 'pat' || mode === 'local-pat' || mode === 'keypair-service'
}

export function configuredEmbedOrigins(env: Pick<WebSdkEdgeEnv, 'ALLOWED_EMBED_ORIGINS'>): string[] {
  return (env.ALLOWED_EMBED_ORIGINS ?? '')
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
export function isEmbedOrigin(origin: string | null | undefined, env: WebSdkEdgeEnv): origin is string {
  if (!origin || origin === 'null') return false
  if (configuredEmbedOrigins(env).includes(origin)) return true
  return env.WEB_SDK_ALLOW_LOCALHOST_ORIGIN === '1' && isLocalhostOrigin(origin)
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
