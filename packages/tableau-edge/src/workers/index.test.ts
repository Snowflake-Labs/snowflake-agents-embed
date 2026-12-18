// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { workerRuntime, type WorkerEnv } from './index'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'

const SPCS_BASE = 'https://pl.example.privatelink.snowflakecomputing.app'

let assets: { fetch: ReturnType<typeof vi.fn> }
let vpc: { fetch: ReturnType<typeof vi.fn> }
let globalFetch: ReturnType<typeof vi.fn>

function env(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ASSETS: assets,
    SPCS_UPSTREAM: 'vpc',
    SPCS_VPC: vpc,
    SPCS_BASE,
    SPCS_PAT: 'pat',
    ...overrides,
  } as unknown as WorkerEnv
}

const run = (request: Request, e: WorkerEnv) => worker.fetch(request as any, e, {} as any) as Promise<Response>

beforeEach(() => {
  assets = { fetch: vi.fn(async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })) }
  vpc = { fetch: vi.fn(async () => new Response('from-spcs')) }
  globalFetch = vi.fn(async () => new Response('from-public'))
  vi.stubGlobal('fetch', globalFetch)
})
afterEach(() => vi.unstubAllGlobals())

describe('workerRuntime', () => {
  it('uses global fetch for public and VPC fetch for vpc, and fails closed', () => {
    expect(workerRuntime(env({ SPCS_UPSTREAM: 'public' })).upstreamFetch).toBe(defaultRuntime.upstreamFetch)
    expect(workerRuntime(env()).requireBotVerify).toBe(false)
    expect(() => workerRuntime(env({ SPCS_VPC: undefined }))).toThrow(/SPCS_VPC/)
    expect(() => workerRuntime(env({ SPCS_UPSTREAM: 'tunnel' }))).toThrow(/Unknown SPCS_UPSTREAM/)
  })
})

describe('Worker fetch', () => {
  it('fails closed with 500 when VPC is misconfigured', async () => {
    const res = await run(new Request('https://edge.example/api/config'), env({ SPCS_VPC: undefined }))
    expect(res.status).toBe(500)
    expect(vpc.fetch).not.toHaveBeenCalled()
  })

  it('sets CSP frame-ancestors on static assets', async () => {
    const res = await run(new Request('https://edge.example/'), env())
    expect(res.headers.get('Content-Security-Policy')).toContain('frame-ancestors')
    expect(res.headers.get('Content-Security-Policy')).toContain('online.tableau.com')
    expect(res.headers.get('Strict-Transport-Security')).toMatch(/max-age=/)
  })

  it('lets Tableau Desktop frame static assets', async () => {
    const ua = 'Tableau Desktop 20262.26.0819.2015; pro; libcurl-client; 64-bit; Mozilla/5.0 (Macintosh) QtWebEngine/6.5.11 Chrome/122.0.0.0'
    const res = await run(new Request('https://edge.example/', { headers: { 'user-agent': ua } }), env())
    expect(res.headers.get('Content-Security-Policy')).not.toContain('frame-ancestors')
    expect(res.headers.get('Content-Security-Policy')).toContain("script-src 'self'")
    expect(res.headers.get('Vary')).toContain('User-Agent')
  })

  it('proxies /oauth/* to SPCS through the VPC binding', async () => {
    const res = await run(new Request('https://edge.example/oauth/start?ticket=abcdef0123456789'), env())
    expect(res.status).toBe(200)
    expect(vpc.fetch).toHaveBeenCalledTimes(1)
    expect((vpc.fetch.mock.calls[0][0] as Request).url).toBe(`${SPCS_BASE}/oauth/start?ticket=abcdef0123456789`)
  })
})

describe('/healthz', () => {
  it('answers from the Worker without touching assets or SPCS', async () => {
    const res = await run(new Request('https://edge.example/healthz'), env())
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('ok')
    expect(assets.fetch).not.toHaveBeenCalled()
    expect(vpc.fetch).not.toHaveBeenCalled()
  })
})
