// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The ServiceNow edge env and its parent allowlist. The SPA is served by this edge at /embed/, so /session,
// /api and /oauth are same-origin calls; ALLOWED_ORIGIN lists the ServiceNow instance origins that may frame
// it. Each is a bare https origin, never * or null. localhost only with SERVICENOW_ALLOW_LOCALHOST_ORIGIN=1.
import { normalizeOrigin, type SpcsProxyEnv } from '@snowflake-agents-embed/edge-core/api-proxy'

export type ServiceNowAuthMode = 'external-oauth' | 'snowflake-oauth' | 'keypair-service' | 'pat' | 'local-pat'

export interface ServiceNowEdgeEnv extends SpcsProxyEnv {
  /** `external-oauth` (default), `snowflake-oauth`, `keypair-service`, `pat` or `local-pat`. */
  SERVICENOW_AUTH_MODE?: string
  /** Comma-separated ServiceNow instance origins that may frame /embed/ and mint a session. */
  ALLOWED_ORIGIN?: string
  /** Optional frame-ancestors override (space-separated sources); defaults to ALLOWED_ORIGIN. */
  SERVICENOW_FRAME_ANCESTORS?: string
  /** Dev only: also accept http(s)://localhost and 127.0.0.1 parent origins. */
  SERVICENOW_ALLOW_LOCALHOST_ORIGIN?: string
  /** Sent upstream as X-Agents-Session, in the service modes only. */
  SERVICENOW_SHARED_SECRET?: string
  /** external-oauth: the instance JWT Provider's public key (SPKI PEM), issuer and audience. */
  SERVICENOW_JWT_PUBLIC_KEY?: string
  SERVICENOW_JWT_ISSUER?: string
  SERVICENOW_JWT_AUDIENCE?: string
  /** Key for the X-Edge-Session handle minted by /session/*. */
  EDGE_SESSION_SECRET?: string
}

const MODES: readonly ServiceNowAuthMode[] = ['external-oauth', 'snowflake-oauth', 'keypair-service', 'pat', 'local-pat']

/** The configured mode, or null when the value is unknown (every mint then fails closed). */
export function authMode(env: Pick<ServiceNowEdgeEnv, 'SERVICENOW_AUTH_MODE'>): ServiceNowAuthMode | null {
  const raw = env.SERVICENOW_AUTH_MODE?.trim() || 'external-oauth'
  return MODES.includes(raw as ServiceNowAuthMode) ? (raw as ServiceNowAuthMode) : null
}

export function isUserTokenMode(mode: ServiceNowAuthMode | null): mode is 'external-oauth' | 'snowflake-oauth' {
  return mode === 'external-oauth' || mode === 'snowflake-oauth'
}

export function isServiceMode(mode: ServiceNowAuthMode | null): mode is 'keypair-service' | 'pat' | 'local-pat' {
  return mode === 'pat' || mode === 'local-pat' || mode === 'keypair-service'
}

export function configuredParentOrigins(env: Pick<ServiceNowEdgeEnv, 'ALLOWED_ORIGIN'>): string[] {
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
export function isParentOrigin(origin: string | null | undefined, env: ServiceNowEdgeEnv): origin is string {
  if (!origin || origin === 'null') return false
  if (configuredParentOrigins(env).includes(origin)) return true
  return env.SERVICENOW_ALLOW_LOCALHOST_ORIGIN === '1' && isLocalhostOrigin(origin)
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
