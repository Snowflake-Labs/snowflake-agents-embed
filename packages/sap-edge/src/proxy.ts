// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// SAP edge: /api/* → SPCS on the shared edge-core handler, plus the session mints and the issuer's JWKS.
//
//   POST /session/jwt          external-oauth: ABAP-signed JWT → origin-bound session holding the edge's own OAuth token
//   POST /session/xsuaa        Work Zone: XSUAA bearer token → 60 s handoff the SPA exchanges at /session/jwt
//   POST /session/service      service modes: origin-bound session
//   GET  /session/info         which mint route the SPA should use
//   GET  /.well-known/jwks.json  external-oauth only: the public keys Snowflake may fetch
//
// The SPA is same-origin with the edge, so every /api XHR must be a same-origin browser call; there is no CORS.
// /api/config (GET/HEAD) is sessionless. Every other /api call presents the X-Edge-Session minted by /session/*,
// whose parent origin must still be allow-listed. A user session forwards its token as X-User-Access-Token; in
// the service modes the edge alone supplies X-Agents-Session. Client copies of either header are dropped.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { canonicalizePath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { sapIssuer } from './issuer'
import { authMode, isParentOrigin, isSameOriginCall, isServiceMode, isUserTokenMode, type SapEdgeEnv } from './origin'
import {
  EDGE_SESSION_HEADER,
  handleJwtSession,
  handleServiceSession,
  handleSessionInfo,
  json,
  openSapSession,
} from './session'
import { handleXsuaaSession } from './xsuaa'

export { type SapEdgeEnv } from './origin'

const MAX_API_BODY = 1_000_000

const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 })

function isConfigRead({ request, pathname }: ApiRequestContext<SapEdgeEnv>): boolean {
  return pathname === '/api/config' && (request.method === 'GET' || request.method === 'HEAD')
}

/** The shared secret goes upstream only in the service modes, and only from the edge. */
function sharedSecretHeaders(env: SapEdgeEnv): Record<string, string> {
  const secret = env.SAP_SHARED_SECRET?.trim()
  return isServiceMode(authMode(env)) && secret ? { 'X-Agents-Session': secret } : {}
}

async function authenticateSap(ctx: ApiRequestContext<SapEdgeEnv>): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  const mode = authMode(env)
  const extraHeaders = sharedSecretHeaders(env)

  const presented = request.headers.get(EDGE_SESSION_HEADER)
  if (!presented) return isConfigRead(ctx) ? { extraHeaders } : unauthorized()
  if (!env.EDGE_SESSION_SECRET) return unauthorized()
  const session = await openSapSession(presented, env.EDGE_SESSION_SECRET)
  if (!session || !isParentOrigin(session.po, env)) return unauthorized()
  if (session.m === 'svc') return isServiceMode(mode) ? { extraHeaders } : unauthorized()
  return isUserTokenMode(mode) ? { userToken: session.tok } : unauthorized()
}

export const handleSapProxy = createApiHandler<SapEdgeEnv>({
  originPolicy: (ctx) => isSameOriginCall(ctx.request, ctx.url),
  maxBodyBytes: () => MAX_API_BODY,
  authenticate: authenticateSap,
})

async function handleJwks(env: SapEdgeEnv): Promise<Response> {
  if (!isUserTokenMode(authMode(env))) return json({ error: 'Not found' }, 404)
  const issuer = sapIssuer(env)
  if (typeof issuer === 'string') return json({ error: `Proxy misconfigured: ${issuer}` }, 500)
  return Response.json(await issuer.issuer.jwks(), { headers: { 'Cache-Control': 'public, max-age=300' } })
}

const baseRoute = createRoute<SapEdgeEnv>({
  handleApi: handleSapProxy,
  postRoutes: {
    '/session/jwt': handleJwtSession,
    '/session/xsuaa': handleXsuaaSession,
    '/session/service': handleServiceSession,
  },
})

export function route(request: Request, env: SapEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
  const pathname = canonicalizePath(new URL(request.url).pathname)
  const readOnly = pathname === '/session/info' || pathname === '/.well-known/jwks.json'
  if (readOnly) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return Promise.resolve(Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'GET' } }))
    }
    return pathname === '/session/info' ? Promise.resolve(handleSessionInfo(env)) : handleJwks(env)
  }
  return baseRoute(request, env, rt)
}
