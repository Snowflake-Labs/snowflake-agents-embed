// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// web-sdk edge: /api/* → SPCS on the shared edge-core handler.
//
// The SPA is same-origin with the edge, so every /api call must be a same-origin browser call; there
// is no CORS on /api or /session. /api/config (GET/HEAD) is sessionless. Every other call presents the
// X-Edge-Session minted by /session/*, whose parent origin must still be allow-listed. A user session
// forwards its verified token as X-User-Access-Token and its tenant as X-Agents-Tenant; in the service
// modes the edge alone supplies X-Agents-Session. Client copies of either header are always dropped.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { canonicalizePath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { authMode, isEmbedOrigin, isSameOriginCall, isServiceMode, type WebSdkEdgeEnv } from './origin'
import { EDGE_SESSION_HEADER, handleServiceSession, handleSessionInfo, openWebSdkSession } from './session'
import { tenantAllowsOrigin } from './tenants'
import { handleJwtSession, handleOidcSession } from './user-session'

export { type WebSdkEdgeEnv } from './origin'

const MAX_API_BODY = 1_000_000

const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 })

function isConfigRead({ request, pathname }: ApiRequestContext<WebSdkEdgeEnv>): boolean {
  return pathname === '/api/config' && (request.method === 'GET' || request.method === 'HEAD')
}

/** The shared secret goes upstream only in the service modes, and only from the edge. */
function sharedSecretHeaders(env: WebSdkEdgeEnv): Record<string, string> {
  const secret = env.WEB_SDK_SHARED_SECRET?.trim()
  return isServiceMode(authMode(env)) && secret ? { 'X-Agents-Session': secret } : {}
}

async function authenticateWebSdk(ctx: ApiRequestContext<WebSdkEdgeEnv>): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  const mode = authMode(env)
  const extraHeaders = sharedSecretHeaders(env)
  const presented = request.headers.get(EDGE_SESSION_HEADER)

  if (!presented) return isConfigRead(ctx) ? { extraHeaders } : unauthorized()
  if (!env.EDGE_SESSION_SECRET) return unauthorized()
  const session = await openWebSdkSession(presented, env.EDGE_SESSION_SECRET)
  if (!session || !isEmbedOrigin(session.po, env)) return unauthorized()
  if (session.m === 'svc') return isServiceMode(mode) ? { extraHeaders } : unauthorized()
  const expected = mode === 'embedder-jwt' ? 'jwt' : mode
  if (session.m !== expected || !tenantAllowsOrigin(session.tenant, session.po, env)) return unauthorized()
  return { userToken: session.tok, extraHeaders: session.tenant ? { 'X-Agents-Tenant': session.tenant } : {} }
}

export const handleWebSdkProxy = createApiHandler<WebSdkEdgeEnv>({
  originPolicy: ({ request, url }) => isSameOriginCall(request, url),
  maxBodyBytes: () => MAX_API_BODY,
  authenticate: authenticateWebSdk,
})

const baseRoute = createRoute<WebSdkEdgeEnv>({
  handleApi: handleWebSdkProxy,
  postRoutes: {
    '/session/jwt': handleJwtSession,
    '/session/oidc': handleOidcSession,
    '/session/service': handleServiceSession,
  },
})

export function route(request: Request, env: WebSdkEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
  const pathname = canonicalizePath(new URL(request.url).pathname)
  if (pathname === '/session/info') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return Promise.resolve(Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'GET' } }))
    }
    return Promise.resolve(handleSessionInfo(env))
  }
  return baseRoute(request, env, rt)
}
