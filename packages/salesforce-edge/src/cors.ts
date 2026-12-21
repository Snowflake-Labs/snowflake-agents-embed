// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The SPA runs on the org's Visualforce origin, so /api and /session are cross-origin calls to the edge.
// CORS is granted only to an allow-listed origin; the credential is the X-Edge-Session header, never a cookie.
import { canonicalizePath, isApiPath } from '@snowflake-agents-embed/edge-core/path'
import { isAllowedOrigin, type SalesforceEdgeEnv } from './origin'

const ALLOW_HEADERS = 'Content-Type, Accept, Accept-Language, X-Request-Id, X-Edge-Session'

export function isCorsPath(pathname: string): boolean {
  return isApiPath(pathname) || pathname.startsWith('/session/')
}

function allowedOriginOf(request: Request, env: SalesforceEdgeEnv): string | null {
  const origin = request.headers.get('Origin')
  return origin && isAllowedOrigin(origin, new URL(request.url), env) ? origin : null
}

export function withCors(res: Response, request: Request, env: SalesforceEdgeEnv): Response {
  const origin = allowedOriginOf(request, env)
  if (!origin) return res
  const headers = new Headers(res.headers)
  headers.set('Access-Control-Allow-Origin', origin)
  headers.append('Vary', 'Origin')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/** Answers a CORS preflight, or returns null when the request is not one for a CORS path. */
export function preflight(request: Request, env: SalesforceEdgeEnv): Response | null {
  if (request.method !== 'OPTIONS') return null
  const pathname = canonicalizePath(new URL(request.url).pathname)
  if (pathname === null || !isCorsPath(pathname)) return null
  const origin = allowedOriginOf(request, env)
  if (!origin) return Response.json({ error: 'Forbidden origin' }, { status: 403 })
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': ALLOW_HEADERS,
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  })
}
