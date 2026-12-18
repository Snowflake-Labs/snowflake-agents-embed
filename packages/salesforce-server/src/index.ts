import type { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { parseConfig, type Config } from './config.js'
import { salesforceCredentialResolver } from './lib/auth.js'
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

export function buildApp(config: Config): Hono {
  return createCortexHostApp({
    config,
    host: { originApp: 'agents_sfdc', credentials: salesforceCredentialResolver(config) },
    allowedOrigins: config.allowedOrigins,
    corsExtraHeaders: ['X-Agents-Session'],
    securityHeaders: SECURITY_HEADERS,
  })
}

/* c8 ignore start */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/salesforce' })
  const config = parseConfig()
  const app = buildApp(config)
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-salesforce-app server listening on ${config.host}:${info.port} [${config.authMode}]`)
  })
}
/* c8 ignore stop */
