// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// ServiceNow edge: /api/* and /oauth/* → SPCS on the shared edge-core handler.
//
// The SPA is same-origin with the edge, so every /api and /oauth XHR must be a same-origin browser call;
// there is no CORS. The sign-in popup's /oauth/start and /oauth/callback navigations carry no Origin and are
// bound by the server's cookie + ticket. /api/config (GET/HEAD) and /oauth/* are sessionless. Every other /api
// call presents the X-Edge-Session minted by /session/*, whose parent instance must still be allow-listed.
// A JWT session forwards the ServiceNow JWT and an OAuth session the broker sid as X-User-Access-Token; in
// the service modes the edge alone supplies X-Agents-Session. Client copies of either header are dropped.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { isCompletionScriptRequest } from '@snowflake-agents-embed/edge-core/oauth-completion'
import { canonicalizePath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { authMode, isParentOrigin, isSameOriginCall, isServiceMode, type ServiceNowEdgeEnv } from './origin'
import {
  EDGE_SESSION_HEADER,
  handleJwtSession,
  handleOAuthSession,
  handleServiceSession,
  handleSessionInfo,
  openServiceNowSession,
} from './session'

export { type ServiceNowEdgeEnv } from './origin'

const MAX_API_BODY = 1_000_000
const MAX_OAUTH_BODY = 4096

const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 })

function isOAuthPath(pathname: string): boolean {
  return pathname === '/oauth' || pathname.startsWith('/oauth/')
}

function isConfigRead({ request, pathname }: ApiRequestContext<ServiceNowEdgeEnv>): boolean {
  return pathname === '/api/config' && (request.method === 'GET' || request.method === 'HEAD')
}

function isOAuthNavigation({ request, pathname }: ApiRequestContext<ServiceNowEdgeEnv>): boolean {
  return request.method === 'GET' && (pathname === '/oauth/start' || pathname === '/oauth/callback')
}

/** The shared secret goes upstream only in the service modes, and only from the edge. */
function sharedSecretHeaders(env: ServiceNowEdgeEnv): Record<string, string> {
  const secret = env.SERVICENOW_SHARED_SECRET?.trim()
  return isServiceMode(authMode(env)) && secret ? { 'X-Agents-Session': secret } : {}
}

async function authenticateServiceNow(ctx: ApiRequestContext<ServiceNowEdgeEnv>): Promise<ApiAuthResult | Response> {
  const { request, env, pathname } = ctx
  const mode = authMode(env)
  const extraHeaders = sharedSecretHeaders(env)
  if (isOAuthPath(pathname)) return mode === 'snowflake-oauth' ? {} : Response.json({ error: 'Not found' }, { status: 404 })

  const presented = request.headers.get(EDGE_SESSION_HEADER)
  if (!presented) return isConfigRead(ctx) ? { extraHeaders } : unauthorized()
  if (!env.EDGE_SESSION_SECRET) return unauthorized()
  const session = await openServiceNowSession(presented, env.EDGE_SESSION_SECRET)
  if (!session || !isParentOrigin(session.po, env)) return unauthorized()
  if (session.m === 'svc') return isServiceMode(mode) ? { extraHeaders } : unauthorized()
  if (session.m === 'jwt') return mode === 'external-oauth' ? { userToken: session.tok } : unauthorized()
  return mode === 'snowflake-oauth' ? { userToken: session.sid } : unauthorized()
}

export const handleServiceNowProxy = createApiHandler<ServiceNowEdgeEnv>({
  originPolicy: (ctx) =>
    isOAuthNavigation(ctx) || isCompletionScriptRequest(ctx.request.method, ctx.pathname) || isSameOriginCall(ctx.request, ctx.url),
  maxBodyBytes: ({ pathname }) => (isOAuthPath(pathname) ? MAX_OAUTH_BODY : MAX_API_BODY),
  authenticate: authenticateServiceNow,
  oauthNavigation: isOAuthNavigation,
})

const baseRoute = createRoute<ServiceNowEdgeEnv>({
  handleApi: handleServiceNowProxy,
  postRoutes: {
    '/session/jwt': handleJwtSession,
    '/session/oauth': handleOAuthSession,
    '/session/service': handleServiceSession,
  },
  extraApiPrefixes: ['/oauth'],
})

export function route(request: Request, env: ServiceNowEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
  const pathname = canonicalizePath(new URL(request.url).pathname)
  if (pathname === '/session/info') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return Promise.resolve(Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'GET' } }))
    }
    return Promise.resolve(handleSessionInfo(env))
  }
  return baseRoute(request, env, rt)
}
