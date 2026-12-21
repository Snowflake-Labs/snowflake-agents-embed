// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Power BI edge: /api/* -> SPCS and POST /token/exchange.
//
// The visual bundles chat-core, so the edge serves no static assets. The visual runs in a
// sandboxed iframe whose Origin is the opaque "null", so there is no origin allow-list;
// the gate is the encrypted X-Edge-Session minted by /token/exchange, which only succeeds
// for a valid Entra token from a Power BI client (ENTRA_ALLOWED_CLIENT_IDS), or the explicit
// shared-secret fallback. Responses use `Access-Control-Allow-Origin: *` without credentials:
// nothing ambient is ever sent.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
  type SpcsProxyEnv,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { canonicalizePath, isApiPath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { createExchangeHandler, type ExchangeEnv } from './exchange'
import { createGatewayHandlers, type GatewayExtras } from './gateway'
import { EDGE_SESSION_HEADER, openGatewaySession, openPowerBiSession } from './session'

export { POWERBI_EDGE_SESSION_ISSUER } from './session'

export const SHARED_SECRET_HEADER = 'X-Agents-Session'
const MAX_API_BODY = 1_000_000

export interface PowerBiEdgeEnv extends SpcsProxyEnv, ExchangeEnv, GatewayExtras {
  /**
   * Fallback gate for private org-store visuals, which cannot use the Power BI AAD auth API.
   * When set, a request carrying this value in X-Agents-Session is proxied with the service
   * PAT only (a shared identity, no per-user token). The value ships inside the .pbiviz, so
   * treat it as a weak gate and keep the PAT's role read-only.
   */
  POWERBI_SHARED_SECRET?: string
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
}

async function secretMatches(provided: string | null, expected: string): Promise<boolean> {
  if (!provided) return false
  const [a, b] = await Promise.all([digest(provided), digest(expected)])
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': `${EDGE_SESSION_HEADER}, ${SHARED_SECRET_HEADER}, Content-Type, Accept, Accept-Language`,
  'Access-Control-Expose-Headers': 'Content-Type, Retry-After',
  'Access-Control-Max-Age': '600',
}

export function withCors(res: Response): Response {
  const headers = new Headers(res.headers)
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

async function authenticate({ request, env }: ApiRequestContext<PowerBiEdgeEnv>): Promise<ApiAuthResult | Response> {
  if (env.POWERBI_SHARED_SECRET && (await secretMatches(request.headers.get(SHARED_SECRET_HEADER), env.POWERBI_SHARED_SECRET))) {
    return {}
  }
  const header = request.headers.get(EDGE_SESSION_HEADER)
  const secret = env.EDGE_SESSION_SECRET
  const opened = header
    ? ((await openPowerBiSession(header, secret)) ?? (await openGatewaySession(header, secret)))
    : null
  if (!opened) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  // The user token only ever comes from the session; forwardToSpcs drops any client-supplied one.
  return { userToken: opened.snowflakeToken }
}

export const handlePowerBiProxy = createApiHandler<PowerBiEdgeEnv>({
  requiredSecrets: ['EDGE_SESSION_SECRET'],
  maxBodyBytes: () => MAX_API_BODY,
  authenticate,
})

const routeImpl = createRoute<PowerBiEdgeEnv>({
  handleApi: handlePowerBiProxy,
  postRoutes: { '/token/exchange': createExchangeHandler(), ...createGatewayHandlers() },
})

/** Returns null for paths the edge does not own. */
export function route(request: Request, env: PowerBiEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
  const pathname = canonicalizePath(new URL(request.url).pathname)
  if (request.method === 'OPTIONS' && pathname !== null && (isApiPath(pathname) || pathname === '/token/exchange' || pathname.startsWith('/session/'))) {
    return Promise.resolve(new Response(null, { status: 204, headers: CORS_HEADERS }))
  }
  const routed = routeImpl(request, env, rt)
  return routed ? routed.then(withCors) : null
}

export { isApiPath }
