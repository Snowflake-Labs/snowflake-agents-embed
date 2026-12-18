import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serve } from '@hono/node-server'
import { parseConfig, type Config } from './config.js'
import { rateLimiter } from '@snowflake-agents-embed/cortex-server/http/rate-limit'
import { registerCortexApiRoutes } from '@snowflake-agents-embed/cortex-server/http/index.routes'
import { assertHostBackendAdapter, type HostBackendAdapter } from '@snowflake-agents-embed/cortex-server/host/hostBackendAdapter'
import { forwardedTokenResolver, isCredentialFailure } from '@snowflake-agents-embed/cortex-server/host/forwarded-token'
import type { SnowflakeCredentialResolver } from '@snowflake-agents-embed/cortex-server/host/credentialResolver'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'
import { isUpstreamTimeoutError } from '@snowflake-agents-embed/cortex-server/snowflake/fetch-timeout'

const SERVER_CSP = [
  "frame-ancestors 'none'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
].join('; ')

// pat/local-pat serve the shared-secret visual: the edge forwards no user token, so the
// container's own service PAT is the credential. entra-sso never falls back.
export function credentialsFor(config: Config, servicePat = process.env.SNOWFLAKE_PAT): SnowflakeCredentialResolver {
  if (config.authMode === 'entra-sso') return forwardedTokenResolver('production')
  const forwarded = forwardedTokenResolver('local-pat')
  return {
    async resolve(c) {
      const r = await forwarded.resolve(c)
      if (!isCredentialFailure(r) || !servicePat) return r
      return { token: servicePat, tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
    },
  }
}

export function buildApp(config: Config): Hono {
  const app = new Hono()
  const host: HostBackendAdapter = {
    originApp: 'agents_powerbi',
    credentials: credentialsFor(config),
  }
  assertHostBackendAdapter(host)

  // The visual runs in a sandboxed iframe with an opaque `Origin: null`; the edge is the real gate.
  app.use('/api/*', cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type', 'X-User-Access-Token', 'Accept'],
    exposeHeaders: ['Content-Type'],
    maxAge: 600,
  }))

  app.use('*', async (c, next) => {
    c.header('Content-Security-Policy', SERVER_CSP)
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    await next()
  })

  const exempt = (c: { req: { path: string } }) => c.req.path === '/healthz'
  app.use('*', rateLimiter({ windowMs: 60_000, max: 600, skip: exempt }))
  app.use('*', rateLimiter({
    windowMs: 60_000,
    max: 60,
    skip: (c) => exempt(c) || !c.req.header('X-User-Access-Token'),
    key: (c) =>
      `tok:${createHash('sha256').update(c.req.header('X-User-Access-Token') ?? '').digest('hex').slice(0, 32)}`,
  }))

  app.get('/healthz', (c) => c.json({ ok: true }))
  registerCortexApiRoutes(app, { config, host })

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

/* c8 ignore start */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/powerbi' })
  const config = parseConfig()
  const app = buildApp(config)
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-powerbi server listening on ${config.host}:${info.port} [${config.authMode}]`)
  })
}
/* c8 ignore stop */
