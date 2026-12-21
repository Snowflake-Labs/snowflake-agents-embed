import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { serve } from '@hono/node-server'
import { parseConfig, type Config } from './config.js'
import { sigmaCredentialResolver } from './lib/auth.js'
import { registerOAuthRoutes } from '@snowflake-agents-embed/cortex-server/auth/oauth-routes'
import { rateLimiter } from '@snowflake-agents-embed/cortex-server/http/rate-limit'
import { createCortexHostApp } from '@snowflake-agents-embed/cortex-server/http/app'
import { loadDotEnv } from '@snowflake-agents-embed/cortex-server/config/load-env'

const SERVER_CSP = [
  "frame-ancestors 'none'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
].join('; ')

const SECURITY_HEADERS = {
  'Content-Security-Policy': SERVER_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
}

const isPollOrRefresh = (path: string) => path === '/oauth/poll' || path === '/oauth/refresh'

/** The OAuth broker's own caps: tiny bodies, a tight start limit and a looser poll/refresh one. */
function registerOAuthLimits(app: Hono): void {
  app.use('/oauth/*', bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.json({ error: 'Payload too large' }, 413) }))
  app.use('/oauth/*', rateLimiter({ windowMs: 60_000, max: 30, skip: (c) => isPollOrRefresh(c.req.path) }))
  app.use('/oauth/*', rateLimiter({ windowMs: 60_000, max: 120, skip: (c) => !isPollOrRefresh(c.req.path) }))
  // New flows get a tighter cap; the broker refuses (never evicts) once its pending table is full.
  app.use('/oauth/init', rateLimiter({ windowMs: 60_000, max: 10 }))
}

export function buildApp(config: Config): Hono {
  return createCortexHostApp({
    config,
    host: { originApp: 'agents_sigma', credentials: sigmaCredentialResolver(config) },
    allowedOrigins: config.allowedOrigins,
    corsExtraHeaders: ['X-Agents-Session'],
    securityHeaders: SECURITY_HEADERS,
    ipLimitExempt: (path) => path.startsWith('/oauth/'),
    hostMiddleware: registerOAuthLimits,
    hostRoutes: (app) => registerOAuthRoutes(app, config, { userField: 'sigmaUser', userLabel: 'Sigma user', bindHostUser: false }),
  })
}

/* c8 ignore start */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/sigma' })
  const config = parseConfig()
  const app = buildApp(config)
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-sigma-app server listening on ${config.host}:${info.port} [${config.authMode}]`)
  })
}
/* c8 ignore stop */
