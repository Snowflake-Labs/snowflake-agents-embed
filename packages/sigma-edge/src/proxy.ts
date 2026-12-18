// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Sigma edge: /api/* and /oauth/* → SPCS on the shared edge-core handler.
//
// /api/config (GET/HEAD) and /oauth/* stay sessionless. Every other /api call presents the
// X-Edge-Session minted by /session/*; a call without one is refused before any credential is
// attached unless SIGMA_EDGE_SESSION=optional (legacy). OAuth sessions carry the broker sid, which only the
// edge forwards as X-User-Access-Token. In the service modes the edge alone supplies
// X-Agents-Session (SIGMA_SHARED_SECRET); a client value is always dropped.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { isCompletionScriptRequest } from '@snowflake-agents-embed/edge-core/oauth-completion'
import { isApiPath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import { isAllowedOrigin, type SigmaEdgeEnv } from './origin'
import {
  EDGE_SESSION_HEADER,
  handleOAuthSession,
  handleServiceSession,
  isOAuthMode,
  isServiceMode,
  openSigmaSession,
  sessionRequired,
} from './session'

export { configuredOrigins, isAllowedOrigin, type SigmaEdgeEnv } from './origin'

const MAX_API_BODY = 1_000_000
const MAX_OAUTH_BODY = 4096

const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 })

function isOAuthPath(pathname: string): boolean {
  return pathname === '/oauth' || pathname.startsWith('/oauth/')
}

function isRead(method: string): boolean {
  return method === 'GET' || method === 'HEAD'
}

function isConfigRead({ request, pathname }: ApiRequestContext<SigmaEdgeEnv>): boolean {
  return pathname === '/api/config' && isRead(request.method)
}

// Browser navigations through the sign-in popup carry no Origin and are bound by the server's cookie + ticket.
function isOAuthNavigation({ request, pathname }: ApiRequestContext<SigmaEdgeEnv>): boolean {
  return request.method === 'GET' && (pathname === '/oauth/start' || pathname === '/oauth/callback')
}

function sigmaOriginPolicy(ctx: ApiRequestContext<SigmaEdgeEnv>): boolean {
  const { request, url, env } = ctx
  if (isOAuthNavigation(ctx) || isCompletionScriptRequest(request.method, ctx.pathname)) return true
  const origin = request.headers.get('Origin')
  // A sandboxed plugin iframe (no allow-same-origin) sends Origin: null.
  const opaqueOrigin = !origin || origin === 'null'
  const sameOriginRead =
    opaqueOrigin &&
    isRead(request.method) &&
    (isConfigRead(ctx) || request.headers.get('Sec-Fetch-Site') === 'same-origin')
  return sameOriginRead || (!!origin && isAllowedOrigin(origin, url, env))
}

/** The shared secret goes upstream only in the service modes, and only from the edge. */
function sharedSecretHeaders(env: SigmaEdgeEnv): Record<string, string> {
  const secret = env.SIGMA_SHARED_SECRET?.trim()
  return isServiceMode(env.SIGMA_AUTH_MODE) && secret ? { 'X-Agents-Session': secret } : {}
}

async function authenticateSigma(ctx: ApiRequestContext<SigmaEdgeEnv>): Promise<ApiAuthResult | Response> {
  const { request, env, pathname } = ctx
  const extraHeaders = sharedSecretHeaders(env)
  const legacyToken = request.headers.get('X-User-Access-Token') ?? undefined
  const presented = request.headers.get(EDGE_SESSION_HEADER)

  if (presented) {
    if (!env.EDGE_SESSION_SECRET) return unauthorized()
    const session = await openSigmaSession(presented, env.EDGE_SESSION_SECRET)
    if (!session) return unauthorized()
    const mode = env.SIGMA_AUTH_MODE
    if (session.m === 'oauth') {
      if (isServiceMode(mode)) return unauthorized()
      return { userToken: session.sid, extraHeaders }
    }
    if (isOAuthMode(mode)) return unauthorized()
    // A service session is bound to the Origin that minted it. A same-origin read carries no
    // Origin, so accept a missing one only for that, and only for a session minted by this edge.
    const origin = request.headers.get('Origin')
    if (origin) {
      if (origin !== session.origin) return unauthorized()
    } else if (!(isRead(request.method) && request.headers.get('Sec-Fetch-Site') === 'same-origin' && session.origin === ctx.url.origin)) {
      return unauthorized()
    }
    return { extraHeaders }
  }

  if (isConfigRead(ctx) || isOAuthPath(pathname)) return { userToken: legacyToken, extraHeaders }
  if (sessionRequired(env)) {
    if (!env.EDGE_SESSION_SECRET) {
      return Response.json({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' }, { status: 500 })
    }
    return unauthorized()
  }
  // SIGMA_EDGE_SESSION=optional: a pre-session SPA build still sends the sid itself.
  return { userToken: legacyToken, extraHeaders }
}

export const handleSigmaProxy = createApiHandler<SigmaEdgeEnv>({
  originPolicy: sigmaOriginPolicy,
  maxBodyBytes: ({ pathname }) => (isOAuthPath(pathname) ? MAX_OAUTH_BODY : MAX_API_BODY),
  authenticate: authenticateSigma,
  oauthNavigation: isOAuthNavigation,
  decorate(res, ctx) {
    if (!isConfigRead(ctx)) return res
    const origin = ctx.request.headers.get('Origin')
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', origin && origin !== 'null' ? origin : '*')
    headers.set('Vary', 'Origin')
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  },
})

export const route = createRoute<SigmaEdgeEnv>({
  handleApi: handleSigmaProxy,
  postRoutes: {
    '/session/oauth': handleOAuthSession,
    '/session/service': handleServiceSession,
  },
  extraApiPrefixes: ['/oauth'],
})

export { isApiPath }
