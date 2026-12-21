// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Salesforce edge: /api/* → SPCS on the shared edge-core handler.
//
// /api/config (GET/HEAD) is sessionless. Every other /api call presents the X-Edge-Session minted by
// /session/*; without one it is refused before any credential is attached. A jwt session carries the
// verified Apex JWT, which only the edge forwards as X-User-Access-Token. In the service modes the
// edge alone supplies X-Agents-Session (SALESFORCE_SHARED_SECRET); a client value is always dropped.
import {
  createApiHandler,
  type ApiAuthResult,
  type ApiRequestContext,
} from '@snowflake-agents-embed/edge-core/api-proxy'
import { canonicalizePath } from '@snowflake-agents-embed/edge-core/path'
import { createRoute } from '@snowflake-agents-embed/edge-core/router'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { isCorsPath, preflight, withCors } from './cors'
import { isAllowedOrigin, isOAuthMode, isServiceMode, type SalesforceEdgeEnv } from './origin'
import { EDGE_SESSION_HEADER, handleJwtSession, handleServiceSession, openSalesforceSession } from './session'

export { configuredOrigins, isAllowedOrigin, type SalesforceEdgeEnv } from './origin'

const MAX_API_BODY = 1_000_000

const unauthorized = () => Response.json({ error: 'Unauthorized' }, { status: 401 })

function isConfigRead({ request, pathname }: ApiRequestContext<SalesforceEdgeEnv>): boolean {
  return pathname === '/api/config' && (request.method === 'GET' || request.method === 'HEAD')
}

/** The shared secret goes upstream only in the service modes, and only from the edge. */
function sharedSecretHeaders(env: SalesforceEdgeEnv): Record<string, string> {
  const secret = env.SALESFORCE_SHARED_SECRET?.trim()
  return isServiceMode(env.SALESFORCE_AUTH_MODE) && secret ? { 'X-Agents-Session': secret } : {}
}

async function authenticateSalesforce(ctx: ApiRequestContext<SalesforceEdgeEnv>): Promise<ApiAuthResult | Response> {
  const { request, env } = ctx
  const extraHeaders = sharedSecretHeaders(env)
  const presented = request.headers.get(EDGE_SESSION_HEADER)

  if (!presented) return isConfigRead(ctx) ? { extraHeaders } : unauthorized()
  if (!env.EDGE_SESSION_SECRET) return unauthorized()
  const session = await openSalesforceSession(presented, env.EDGE_SESSION_SECRET)
  if (!session) return unauthorized()
  const origin = request.headers.get('Origin')
  if (!origin || origin !== session.origin) return unauthorized()
  if (session.m === 'jwt') {
    return isOAuthMode(env.SALESFORCE_AUTH_MODE) ? { userToken: session.jwt } : unauthorized()
  }
  return isServiceMode(env.SALESFORCE_AUTH_MODE) ? { extraHeaders } : unauthorized()
}

export const handleSalesforceProxy = createApiHandler<SalesforceEdgeEnv>({
  originPolicy: ({ request, url, env }) => {
    const origin = request.headers.get('Origin')
    return !!origin && isAllowedOrigin(origin, url, env)
  },
  maxBodyBytes: () => MAX_API_BODY,
  authenticate: authenticateSalesforce,
})

const baseRoute = createRoute<SalesforceEdgeEnv>({
  handleApi: handleSalesforceProxy,
  postRoutes: {
    '/session/jwt': handleJwtSession,
    '/session/service': handleServiceSession,
  },
})

export function route(request: Request, env: SalesforceEdgeEnv, rt: EdgeRuntime): Promise<Response> | null {
  const early = preflight(request, env)
  if (early) return Promise.resolve(early)
  const pending = baseRoute(request, env, rt)
  const pathname = canonicalizePath(new URL(request.url).pathname)
  if (!pending || pathname === null || !isCorsPath(pathname)) return pending
  return pending.then((res) => withCors(res, request, env))
}
