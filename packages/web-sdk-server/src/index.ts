// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { parseConfig, type Config } from './config.js'
import { webSdkCredentialResolver } from './lib/auth.js'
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
    host: { originApp: 'agents_websdk', credentials: webSdkCredentialResolver(config) },
    allowedOrigins: config.allowedOrigins,
    corsExtraHeaders: ['X-Agents-Session', 'X-Agents-Tenant'],
    securityHeaders: SECURITY_HEADERS,
  })
}

/* c8 ignore start */
if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv({ appDir: 'apps/web-sdk' })
  const config = parseConfig()
  const app = buildApp(config)
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`agents-web-sdk server listening on ${config.host}:${info.port} [${config.authMode}]`)
  })
}
/* c8 ignore stop */
