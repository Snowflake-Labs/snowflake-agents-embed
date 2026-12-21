// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi } from 'vitest'
import { createCortexHostApp, DEFAULT_MAX_BODY_BYTES, type CortexHostAppOptions } from './app.js'
import { STUB_HOST } from './test-support.js'
import { UpstreamTimeoutError } from '../snowflake/fetch-timeout.js'

const config: CortexHostAppOptions['config'] = {
  snowflakeAccount: 'testacct',
  port: 3000,
  defaultAgentFqn: '',
  agentAllowList: [],
  agentDiscovery: 'dynamic',
  featureFlags: { fileUpload: true, deepResearch: true, skills: true, webSearch: true, richComposer: true, nativeStreamFlags: true },
}

function build(over: Partial<CortexHostAppOptions> = {}) {
  return createCortexHostApp({
    config,
    host: STUB_HOST,
    allowedOrigins: ['https://ok.example'],
    securityHeaders: { 'X-Test-Header': 'yes' },
    ...over,
  })
}

const big = 'x'.repeat(DEFAULT_MAX_BODY_BYTES + 1)

describe('createCortexHostApp', () => {
  it('serves /healthz with the security headers', async () => {
    const res = await build().request('/healthz')
    expect(await res.json()).toEqual({ ok: true })
    expect(res.headers.get('X-Test-Header')).toBe('yes')
  })

  it('echoes only allowed origins, with the extra headers and credentials when asked', async () => {
    const app = build({ corsExtraHeaders: ['X-Extra'], corsCredentials: true })
    const ok = await app.request('/api/config', {
      method: 'OPTIONS',
      headers: { Origin: 'https://ok.example', 'Access-Control-Request-Method': 'POST' },
    })
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://ok.example')
    expect(ok.headers.get('Access-Control-Allow-Headers')).toContain('X-Extra')
    expect(ok.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    const bad = await app.request('/api/config', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    })
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('omits Allow-Credentials by default', async () => {
    const res = await build().request('/api/config', {
      method: 'OPTIONS',
      headers: { Origin: 'https://ok.example', 'Access-Control-Request-Method': 'POST' },
    })
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull()
  })

  it('caps bodies at the default unless the path has its own limit', async () => {
    let reached = 0
    const app = build({
      bodyLimitExempt: (p) => p === '/host/big',
      hostRoutes: (a) => {
        a.post('/host/small', async (c) => { reached++; await c.req.text(); return c.json({ ok: true }) })
        a.post('/host/big', async (c) => { reached++; await c.req.text(); return c.json({ ok: true }) })
      },
    })
    const small = await app.request('/host/small', { method: 'POST', body: big })
    expect(small.status).toBe(413)
    expect(await small.json()).toEqual({ error: 'Payload too large' })
    expect((await app.request('/host/big', { method: 'POST', body: big })).status).toBe(200)
    expect(reached).toBe(1)
  })

  it('leaves /api/agent/run to its own 5 MB cap', async () => {
    const res = await build().request('/api/agent/run', { method: 'POST', body: big, headers: { 'Content-Type': 'application/json' } })
    expect(res.status).not.toBe(413)
  })

  it('rate-limits per token and exempts the configured paths', async () => {
    const app = build({
      rateLimitExempt: (p) => p === '/host/hook',
      hostRoutes: (a) => {
        a.get('/host/hook', (c) => c.text('ok'))
        a.get('/host/x', (c) => c.text('ok'))
      },
    })
    const get = (path: string, tok: string) =>
      app.request(path, { headers: { 'X-User-Access-Token': tok, 'X-Forwarded-For': '10.0.0.1' } })
    for (let i = 0; i < 60; i++) expect((await get('/host/x', 'a')).status).toBe(200)
    expect((await get('/host/x', 'a')).status).toBe(429)
    expect((await get('/host/x', 'b')).status).toBe(200)
    for (let i = 0; i < 70; i++) expect((await get('/host/hook', 'a')).status).toBe(200)
  })

  it('runs host middleware before the rate-limit tiers and host routes before the shared ones', async () => {
    const order: string[] = []
    const app = build({
      hostMiddleware: (a) => a.use('*', async (_c, next) => { order.push('mw'); await next() }),
      hostRoutes: (a) => a.get('/api/config', (c) => { order.push('host'); return c.json({ host: true }) }),
    })
    const res = await app.request('/api/config')
    expect(await res.json()).toEqual({ host: true })
    expect(order).toEqual(['mw', 'host'])
  })

  it('maps upstream timeouts to 504 and hides other error messages', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = build({
      hostRoutes: (a) => {
        a.get('/host/timeout', () => { throw new UpstreamTimeoutError('https://secret.example', 1) })
        a.get('/host/boom', () => { throw new Error('secret detail') })
      },
    })
    const t = await app.request('/host/timeout')
    expect(t.status).toBe(504)
    expect(t.headers.get('Retry-After')).toBe('30')
    expect(await t.json()).toEqual({ error: 'Upstream timed out', code: 'upstream_timeout' })
    const b = await app.request('/host/boom')
    expect(b.status).toBe(500)
    expect(await b.text()).not.toContain('secret')
    err.mockRestore()
  })

  it('rejects an origin tag over the Cortex cap at build time', () => {
    expect(() => build({ host: { ...STUB_HOST, originApp: 'x'.repeat(64) } })).toThrow(/origin_application/)
  })
})
