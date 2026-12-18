// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { baseEnv, browser, PARENT } from '../test-helpers'
import worker, { workerRuntime, type WorkerEnv } from './index'

const ASSETS = {
  fetch: async (r: Request) => {
    const path = new URL(r.url).pathname
    if (path === '/embed/index.html') return new Response('<html/>', { headers: { 'content-type': 'text/html' } })
    return new Response(null, { status: 404 })
  },
}
const env = (o: Partial<WorkerEnv> = {}) => ({ ...baseEnv, SERVICENOW_AUTH_MODE: 'pat', SERVICENOW_SHARED_SECRET: 'x'.repeat(40), ASSETS, ...o }) as WorkerEnv
const run = (request: Request, e: WorkerEnv) => worker.fetch(request as never, e as never) as Promise<Response>

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true }))))
afterEach(() => vi.unstubAllGlobals())

describe('worker', () => {
  it('frames /embed/ for the allow-listed parents only', async () => {
    const res = await run(new Request('https://edge.example/embed/'), env())
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Security-Policy')).toContain(`frame-ancestors ${PARENT}`)
    const other = await run(new Request('https://edge.example/sdk.js'), env())
    expect(other.status).toBe(404)
    expect(other.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })
  it('routes /api and /session before assets, and 404s everything else', async () => {
    expect((await run(browser('/api/config'), env())).status).toBe(200)
    expect((await run(new Request('https://edge.example/session/other', { method: 'POST' }), env())).status).toBe(404)
    expect((await run(new Request('https://edge.example/'), env())).status).toBe(404)
    expect((await run(new Request('https://edge.example/healthz'), env())).status).toBe(200)
  })
  it('works without an ASSETS binding: embed 500', async () => {
    expect((await run(new Request('https://edge.example/embed/'), env({ ASSETS: undefined }))).status).toBe(500)
  })
  it('workerRuntime fails closed without the VPC binding', () => {
    expect(() => workerRuntime(env({ SPCS_UPSTREAM: 'vpc' }))).toThrow(/SPCS_VPC/)
    expect(workerRuntime(env()).requireBotVerify).toBe(false)
  })
})
