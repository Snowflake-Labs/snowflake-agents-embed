// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { workerRuntime, type WorkerEnv } from './index'

const env = (o: Partial<WorkerEnv> = {}) =>
  ({ SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', EDGE_SESSION_SECRET: 's'.repeat(40), ALLOWED_ORIGIN: 'https://a--c.vf.force.com', SALESFORCE_AUTH_MODE: 'pat', ...o }) as WorkerEnv
const run = (request: Request, e: WorkerEnv) => worker.fetch(request as never, e as never, {} as never) as Promise<Response>

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true }))))
afterEach(() => vi.unstubAllGlobals())

describe('worker', () => {
  it('works with no ASSETS binding: unrouted paths 404, healthz answers', async () => {
    expect((await run(new Request('https://edge.example/'), env())).status).toBe(404)
    expect((await run(new Request('https://edge.example/healthz'), env())).status).toBe(200)
  })
  it('serves the session and API routes with CORS and the CSP', async () => {
    const res = await run(new Request('https://edge.example/api/config', { headers: { Origin: 'https://a--c.vf.force.com' } }), env())
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://a--c.vf.force.com')
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })
  it('workerRuntime fails closed without the VPC binding', () => {
    expect(() => workerRuntime(env({ SPCS_UPSTREAM: 'vpc' }))).toThrow(/SPCS_VPC/)
    expect(workerRuntime(env()).requireBotVerify).toBe(false)
  })
})
