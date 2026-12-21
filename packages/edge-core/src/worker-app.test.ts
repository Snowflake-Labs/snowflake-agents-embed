// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkerApp, type WorkerAppEnv } from './worker-app'
import type { EdgeRuntime } from './runtime'

let assets: { fetch: ReturnType<typeof vi.fn> }
let vpc: { fetch: ReturnType<typeof vi.fn> }

beforeEach(() => {
  assets = { fetch: vi.fn(async () => new Response('<html>', { headers: { Vary: 'Accept-Encoding' } })) }
  vpc = { fetch: vi.fn(async () => new Response('spcs')) }
})

const env = (o: Partial<WorkerAppEnv> = {}): WorkerAppEnv => ({ ASSETS: assets, SPCS_UPSTREAM: 'vpc', SPCS_VPC: vpc, ...o })
const headers = () => ({ 'Content-Security-Policy': "object-src 'none'", Vary: 'User-Agent' })

describe('createWorkerApp', () => {
  it('routes first, falls back to assets, and hands the route the configured runtime', async () => {
    let seen: EdgeRuntime | undefined
    const app = createWorkerApp<WorkerAppEnv>({
      route: (req, _env, rt) => {
        seen = rt
        return new URL(req.url).pathname === '/api/x' ? rt.upstreamFetch(req) : null
      },
      requireBotVerify: false,
    })
    expect(await (await app.fetch(new Request('https://e.test/api/x'), env())).text()).toBe('spcs')
    expect(seen?.requireBotVerify).toBe(false)
    expect(await (await app.fetch(new Request('https://e.test/'), env())).text()).toBe('<html>')
  })

  it('fails closed with 500 on a bad upstream setting, before routing', async () => {
    const route = vi.fn(() => null)
    const app = createWorkerApp<WorkerAppEnv>({ route, requireBotVerify: true })
    const res = await app.fetch(new Request('https://e.test/api/x'), env({ SPCS_VPC: undefined }))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Edge misconfigured' })
    expect(route).not.toHaveBeenCalled()
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('leaves responses untouched without securityHeaders, and passes /healthz through by default', async () => {
    const app = createWorkerApp<WorkerAppEnv>({ route: () => null, requireBotVerify: true })
    const res = await app.fetch(new Request('https://e.test/healthz'), env())
    expect(await res.text()).toBe('<html>')
    expect(res.headers.get('content-security-policy')).toBeNull()
  })

  it('answers /healthz itself and sets security headers on every response when asked', async () => {
    const app = createWorkerApp<WorkerAppEnv>({
      route: () => Promise.resolve(new Response('r', { headers: { Vary: 'Origin' } })),
      requireBotVerify: false,
      healthz: true,
      securityHeaders: headers,
    })
    const health = await app.fetch(new Request('https://e.test/healthz'), env())
    expect(await health.text()).toBe('ok')
    expect(health.headers.get('cache-control')).toBe('no-store')
    expect(health.headers.get('content-security-policy')).toBe("object-src 'none'")
    const routed = await app.fetch(new Request('https://e.test/api/x'), env())
    expect(routed.headers.get('vary')).toBe('Origin, User-Agent')
    expect(vpc.fetch).not.toHaveBeenCalled()
  })
})
