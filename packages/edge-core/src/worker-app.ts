// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entry for a host: its router, then its static assets.

import type { EdgeRuntime } from './runtime'
import { setSecurityHeaders } from './security-headers'
import { createWorkerRuntime, type WorkerUpstreamEnv } from './worker-runtime'

export interface AssetFetcher {
  fetch(request: Request): Promise<Response>
}

export interface WorkerAppEnv extends WorkerUpstreamEnv {
  ASSETS: AssetFetcher
}

export type WorkerRoute<E> = (request: Request, env: E, rt: EdgeRuntime) => Promise<Response> | null

export interface WorkerAppOptions<E> {
  route: WorkerRoute<E>
  /** Verify the Bot Connector JWT at the edge, in every upstream mode. */
  requireBotVerify: boolean
  /**
   * Page headers to set on every response. Omit when the assets carry their own (_headers),
   * so routed responses stay as the router built them.
   */
  securityHeaders?: (request: Request, env: E) => Record<string, string>
  /** Answer /healthz in the Worker rather than letting it fall through to the assets. */
  healthz?: boolean
}

export function createWorkerApp<E extends WorkerAppEnv>(opts: WorkerAppOptions<E>) {
  const finish = (res: Response, request: Request, env: E): Response => {
    if (!opts.securityHeaders) return res
    const headers = new Headers(res.headers)
    setSecurityHeaders(headers, opts.securityHeaders(request, env))
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }

  return {
    async fetch(request: Request, env: E): Promise<Response> {
      let rt: EdgeRuntime
      try {
        rt = createWorkerRuntime(env, { requireBotVerify: opts.requireBotVerify })
      } catch (err) {
        // Fail closed: a bad upstream setting must not proxy anything.
        console.error('Edge misconfigured:', (err as Error).message)
        return Response.json({ error: 'Edge misconfigured' }, { status: 500 })
      }
      if (opts.healthz && new URL(request.url).pathname === '/healthz') {
        return finish(new Response('ok', { headers: { 'cache-control': 'no-store' } }), request, env)
      }
      const routed = await opts.route(request, env, rt)
      return finish(routed ?? (await env.ASSETS.fetch(request)), request, env)
    },
  }
}
