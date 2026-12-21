// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import { rateLimiter } from './rate-limit.js'
import { registerCortexApiRoutes } from './index.routes.js'
import { assertHostBackendAdapter, type HostBackendAdapter } from '../host/hostBackendAdapter.js'
import { isUpstreamTimeoutError } from '../snowflake/fetch-timeout.js'
import type { CortexRuntimeConfig } from '../config/runtime.js'

/** Default cap for JSON routes without their own; generous for title/telemetry/feedback bodies. */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024

/** Routes that carry their own, larger cap (stacked bodyLimits enforce the stricter one). */
const SHARED_OWN_BODY_LIMIT = ['/api/agent/run']

type PathPredicate = (path: string) => boolean

export interface CortexHostAppOptions {
  config: CortexRuntimeConfig
  host: HostBackendAdapter
  allowedOrigins: readonly string[]
  /** Request headers allowed cross-origin beyond the shared set. */
  corsExtraHeaders?: string[]
  corsCredentials?: boolean
  /** Set on every response. */
  securityHeaders: Record<string, string>
  /** Paths outside both rate-limit tiers (in addition to /healthz), e.g. a server-to-server webhook. */
  rateLimitExempt?: PathPredicate
  /** Paths outside the per-IP tier only, because the host limits them itself. */
  ipLimitExempt?: PathPredicate
  /** Paths outside the default body cap because their route sets a larger one. */
  bodyLimitExempt?: PathPredicate
  /** Host middleware that must run before the shared rate-limit tiers. */
  hostMiddleware?: (app: Hono) => void
  /** Host routes, registered before the shared Cortex routes. */
  hostRoutes?: (app: Hono) => void
}

/**
 * The server skeleton every host shares: CORS on /api, security headers, a default body cap,
 * two rate-limit tiers, /healthz, the shared Cortex routes and an error handler that never
 * leaks err.message. A host supplies only its backend adapter and its own routes.
 */
export function createCortexHostApp(opts: CortexHostAppOptions): Hono {
  assertHostBackendAdapter(opts.host)
  const app = new Hono()

  // The SPCS ingress forwards Access-Control headers from the app response when the app sets
  // them explicitly - it only strips headers the app does NOT set.
  const allowed = opts.allowedOrigins
  app.use('/api/*', cors({
    origin: (origin) => (allowed.includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type', 'X-User-Access-Token', ...(opts.corsExtraHeaders ?? []), 'Accept'],
    exposeHeaders: ['Content-Type'],
    maxAge: 600,
    ...(opts.corsCredentials ? { credentials: true } : {}),
  }))

  app.use('*', async (c, next) => {
    for (const [name, value] of Object.entries(opts.securityHeaders)) c.header(name, value)
    await next()
  })

  const ownLimit = (path: string) => SHARED_OWN_BODY_LIMIT.includes(path) || (opts.bodyLimitExempt?.(path) ?? false)
  const capBody = bodyLimit({
    maxSize: DEFAULT_MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'Payload too large' }, 413),
  })
  app.use('*', (c, next) => (ownLimit(c.req.path) ? next() : capBody(c, next)))

  opts.hostMiddleware?.(app)

  // Two tiers. The outer per-IP bound is deliberately generous: the IP is usually a corporate
  // egress NAT shared by a whole tenant, and one page load fires several requests (config,
  // agents, threads, run, title, telemetry). It only caps a single hostile source. The inner
  // bucket is per caller, keyed on a hash of the user's access token, so one noisy user cannot
  // starve colleagues behind the same NAT. Requests without a token are governed by the outer
  // limiter alone. /healthz is the SPCS readiness probe.
  const exempt = (c: Context) => c.req.path === '/healthz' || (opts.rateLimitExempt?.(c.req.path) ?? false)
  app.use('*', rateLimiter({
    windowMs: 60_000,
    max: 600,
    skip: (c) => exempt(c) || (opts.ipLimitExempt?.(c.req.path) ?? false),
  }))
  app.use('*', rateLimiter({
    windowMs: 60_000,
    max: 60,
    skip: (c) => exempt(c) || !c.req.header('X-User-Access-Token'),
    key: (c) =>
      `tok:${createHash('sha256').update(c.req.header('X-User-Access-Token') ?? '').digest('hex').slice(0, 32)}`,
  }))

  // Liveness/readiness probe for SPCS. Body is non-sensitive on purpose - this path is
  // unauthenticated and reachable on the public ingress.
  app.get('/healthz', (c) => c.json({ ok: true }))

  opts.hostRoutes?.(app)
  registerCortexApiRoutes(app, { config: opts.config, host: opts.host })

  // Without this, Hono's default handler serializes err.message (which can include upstream
  // detail) straight into the response body.
  app.onError((err, c) => {
    if (isUpstreamTimeoutError(err)) {
      c.header('Retry-After', '30')
      return c.json({ error: 'Upstream timed out', code: 'upstream_timeout' }, 504)
    }
    console.error('Unhandled server error:', err)
    return c.json({ error: 'Internal server error' }, 500)
  })

  return app
}
