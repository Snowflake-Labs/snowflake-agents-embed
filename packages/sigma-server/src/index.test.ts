import { describe, it, expect } from 'vitest'
import { buildApp } from './index.js'
import type { Config } from './config.js'

/**
 * Route-table regression guard, mirroring packages/relay/src/index.test.ts: asserts
 * which endpoints this host's composed app actually serves. A route present is
 * inferred from the response NOT being Hono's default 404.
 */
function testConfig(): Config {
  return {
    authMode: 'pat',
    snowflakeAccount: 'testacct',
    port: 3000,
    defaultAgentFqn: '',
    agentAllowList: [],
    agentDiscovery: 'dynamic',
    allowServiceTokenFallback: false,
    featureFlags: {
      fileUpload: false, deepResearch: false, skills: false,
      webSearch: false, richComposer: false, nativeStreamFlags: false,
    },
    adminCeiling: { allowSummaryData: true, maxSummaryRows: 500, allowWriteback: false, writebackKinds: [] },
    allowedOrigins: [],
  }
}

const ROUTES_PRESENT: Array<[string, string]> = [
  ['GET', '/healthz'],
  ['GET', '/api/config'],
  ['GET', '/api/agents'],
  ['GET', '/api/agents/sample-questions'],
  ['GET', '/api/agents/details'],
  ['POST', '/api/agent/run'],
  ['GET', '/api/statements/some-handle'],
  ['POST', '/api/feedback'],
  ['POST', '/api/generate-title'],
  ['POST', '/api/telemetry'],
  ['GET', '/api/mcp/connections'],
  ['POST', '/api/mcp/oauth/start'],
  ['POST', '/api/mcp/oauth/finish'],
  ['POST', '/oauth/init'],
  ['GET', '/oauth/start'],
  ['GET', '/oauth/callback'],
  ['POST', '/oauth/poll'],
  ['POST', '/oauth/refresh'],
  ['GET', '/api/threads'],
  ['GET', '/api/threads/search'],
  ['GET', '/api/threads/123'],
  ['POST', '/api/threads'],
  ['POST', '/api/threads/123'],
  ['DELETE', '/api/threads/123'],
]

// Routes that exist on other hosts but must NOT exist here: no Apex (no aggregate
// route), no Teams bot layer, no Entra token exchange.
const ROUTES_ABSENT: Array<[string, string]> = [
  ['POST', '/api/agent/aggregate'],
  ['POST', '/api/bot/messages'],
  ['POST', '/api/token/exchange'],
]

describe('sigma-server route table', () => {
  const app = buildApp(testConfig())

  it.each(ROUTES_PRESENT)('serves %s %s', async (method, path) => {
    const res = await app.request(path, { method })
    expect(res.status).not.toBe(404)
  })

  it.each(ROUTES_ABSENT)('does not serve %s %s', async (method, path) => {
    const res = await app.request(path, { method })
    expect(res.status).toBe(404)
  })

  it('exposes /healthz as a non-sensitive liveness body', async () => {
    const res = await app.request('/healthz')
    expect(await res.json()).toEqual({ ok: true })
  })

  it('sets frame-ancestors none on every response', async () => {
    const res = await app.request('/healthz')
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })
})
