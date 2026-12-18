// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { canonicalizePath, isApiPath, isDeniedTokenApiPath } from './path'
import type { EdgeRuntime } from './runtime'

export type EdgeHandler<E> = (request: Request, env: E, rt: EdgeRuntime) => Promise<Response>

export interface EdgeRouterOptions<E> {
  handleApi: EdgeHandler<E>
  postRoutes?: Record<string, EdgeHandler<E>>
  extraApiPrefixes?: string[]
}

function matchesExtra(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

export function createRoute<E>(opts: EdgeRouterOptions<E>) {
  const postRoutes = opts.postRoutes ?? {}
  const extra = opts.extraApiPrefixes ?? []
  return function route(request: Request, env: E, rt: EdgeRuntime): Promise<Response> | null {
    const pathname = canonicalizePath(new URL(request.url).pathname)
    if (pathname === null) {
      return Promise.resolve(Response.json({ error: 'Bad request' }, { status: 400 }))
    }
    if (isDeniedTokenApiPath(pathname)) {
      return Promise.resolve(Response.json({ error: 'Not found' }, { status: 404 }))
    }
    if (isApiPath(pathname) || matchesExtra(pathname, extra)) return opts.handleApi(request, env, rt)
    const handler = Object.hasOwn(postRoutes, pathname) ? postRoutes[pathname] : undefined
    if (!handler) return null
    if (request.method !== 'POST') {
      return Promise.resolve(
        Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'POST' } }),
      )
    }
    return handler(request, env, rt)
  }
}

export { canonicalizePath, isApiPath, isDeniedTokenApiPath } from './path'
