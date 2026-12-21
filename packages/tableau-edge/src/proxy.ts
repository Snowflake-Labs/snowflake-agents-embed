// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Tableau edge: /api/* and /oauth/* → SPCS on the shared edge-core handler.
//
// /api/config (GET/HEAD) and /oauth/* stay sessionless. Every other /api call presents the
// X-Edge-Session minted by /session/*; with TABLEAU_EDGE_SESSION=required a call without one is
// refused before any credential is attached. OAuth sessions carry the broker sid, which only the
// edge forwards as X-User-Access-Token. In the service modes the edge alone supplies
// X-Agents-Session (TABLEAU_SHARED_SECRET); a client value is always dropped.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { isCompletionScriptRequest } from '@snowflake-agents-embed/edge-core/oauth-completion'
import { isApiPath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import { isAllowedOrigin, type TableauEdgeEnv } from './origin'
import {
  EDGE_SESSION_HEADER,
  handleOAuthSession,
  handleServiceSession,
  isOAuthMode,
  isServiceMode,
  openTableauSession,
  sessionRequired,
} from './session'

export { configuredOrigins, isAllowedOrigin, type TableauEdgeEnv } from './origin'

const MAX_API_BODY = 1_000_000
const MAX_OAUTH_BODY = 4096

const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 })

function isOAuthPath(pathname: string): boolean {
  return pathname === '/oauth' || pathname.startsWith('/oauth/')
}

function isRead(method: string): boolean {
  return method === 'GET' || method === 'HEAD'
}

function isConfigRead({ request, pathname }: ApiRequestContext<TableauEdgeEnv>): boolean {
  return pathname === '/api/config' && isRead(request.method)
}

// Browser navigations through the sign-in popup carry no Origin and are bound by the server's cookie + ticket.
function isOAuthNavigation({ request, pathname }: ApiRequestContext<TableauEdgeEnv>): boolean {
  return request.method === 'GET' && (pathname === '/oauth/start' || pathname === '/oauth/callback')
}

function tableauOriginPolicy(ctx: ApiRequestContext<TableauEdgeEnv>): boolean {
  const { request, url, env } = ctx
  if (isOAuthNavigation(ctx) || isCompletionScriptRequest(request.method, ctx.pathname)) return true
  const origin = request.headers.get('Origin')
  // Tableau's Configure dialog often sends Origin: null (opaque/sandboxed iframe).
  const opaqueOrigin = !origin || origin === 'null'
  const sameOriginRead =
    opaqueOrigin &&
    isRead(request.method) &&
    (isConfigRead(ctx) || request.headers.get('Sec-Fetch-Site') === 'same-origin')
  return sameOriginRead || (!!origin && isAllowedOrigin(origin, url, env))
}

/** The shared secret goes upstream only in the service modes, and only from the edge. */
function sharedSecretHeaders(env: TableauEdgeEnv): Record<string, string> {
  const secret = env.TABLEAU_SHARED_SECRET?.trim()
  return isServiceMode(env.TABLEAU_AUTH_MODE) && secret ? { 'X-Agents-Session': secret } : {}
}

async function authenticateTableau(ctx: ApiRequestContext<TableauEdgeEnv>): Promise<ApiAuthResult | Response> {
  const { request, env, pathname } = ctx
  const extraHeaders = sharedSecretHeaders(env)
  const legacyToken = request.headers.get('X-User-Access-Token') ?? undefined
  const presented = request.headers.get(EDGE_SESSION_HEADER)

  if (presented) {
    if (!env.EDGE_SESSION_SECRET) return unauthorized()
    const session = await openTableauSession(presented, env.EDGE_SESSION_SECRET)
    if (!session) return unauthorized()
    const mode = env.TABLEAU_AUTH_MODE
    if (session.m === 'oauth') {
      if (isServiceMode(mode)) return unauthorized()
      return { userToken: session.sid, extraHeaders }
    }
    if (isOAuthMode(mode)) return unauthorized()
    const origin = request.headers.get('Origin')
    if (origin && origin !== session.origin) return unauthorized()
    return { extraHeaders }
  }

  if (isConfigRead(ctx) || isOAuthPath(pathname)) return { userToken: legacyToken, extraHeaders }
  if (sessionRequired(env)) {
    if (!env.EDGE_SESSION_SECRET) {
      return Response.json({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' }, { status: 500 })
    }
    return unauthorized()
  }
  // TABLEAU_EDGE_SESSION=optional: a pre-session SPA build still sends the sid itself.
  return { userToken: legacyToken, extraHeaders }
}

export const handleTableauProxy = createApiHandler<TableauEdgeEnv>({
  originPolicy: tableauOriginPolicy,
  maxBodyBytes: ({ pathname }) => (isOAuthPath(pathname) ? MAX_OAUTH_BODY : MAX_API_BODY),
  authenticate: authenticateTableau,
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

export const route = createRoute<TableauEdgeEnv>({
  handleApi: handleTableauProxy,
  postRoutes: {
    '/session/oauth': handleOAuthSession,
    '/session/service': handleServiceSession,
  },
  extraApiPrefixes: ['/oauth'],
})

export { isApiPath }
