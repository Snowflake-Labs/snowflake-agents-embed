// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { workerRuntime, type WorkerEnv } from './index'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { slackSignature } from '../signature'

let assets: { fetch: ReturnType<typeof vi.fn> }
let vpc: { fetch: ReturnType<typeof vi.fn> }

function env(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ASSETS: assets,
    SPCS_UPSTREAM: 'vpc',
    SPCS_VPC: vpc,
    SPCS_BASE: 'https://spcs.example',
    SPCS_PAT: 'pat',
    SLACK_AUTH_MODE: 'pat',
    SLACK_SIGNING_SECRET: 'signing',
    SLACK_TEAM_ID: 'T1',
    SLACK_SHARED_SECRET: 'shared',
    ...overrides,
  } as unknown as WorkerEnv
}

const run = (request: Request, e: WorkerEnv) => worker.fetch(request as never, e, {} as never) as Promise<Response>

beforeEach(() => {
  assets = { fetch: vi.fn(async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })) }
  vpc = { fetch: vi.fn(async () => new Response('from-spcs')) }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('from-public')))
})
afterEach(() => vi.unstubAllGlobals())

describe('workerRuntime', () => {
  it('uses global fetch for public and VPC fetch for vpc, and fails closed', () => {
    expect(workerRuntime(env({ SPCS_UPSTREAM: 'public' })).upstreamFetch).toBe(defaultRuntime.upstreamFetch)
    expect(() => workerRuntime(env({ SPCS_VPC: undefined }))).toThrow(/SPCS_VPC/)
  })
})

describe('Worker fetch', () => {
  it('fails closed with 500 when VPC is misconfigured', async () => {
    const res = await run(new Request('https://edge.example/api/slack/events', { method: 'POST', body: '{}' }), env({ SPCS_VPC: undefined }))
    expect(res.status).toBe(500)
    expect(vpc.fetch).not.toHaveBeenCalled()
  })

  it('forbids framing static assets', async () => {
    const res = await run(new Request('https://edge.example/'), env())
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('Strict-Transport-Security')).toMatch(/max-age=/)
  })

  it('relays a signed webhook through the VPC binding', async () => {
    const ts = String(Math.floor(Date.now() / 1000))
    const body = '{"type":"event_callback","team_id":"T1","event":{"user":"U1"}}'
    const sig = await slackSignature('signing', ts, new TextEncoder().encode(body))
    const req = new Request('https://edge.example/api/slack/events', {
      method: 'POST',
      headers: { 'X-Slack-Request-Timestamp': ts, 'X-Slack-Signature': sig },
      body,
    })
    const res = await run(req, env())
    expect(res.status).toBe(200)
    expect((vpc.fetch.mock.calls[0][0] as Request).url).toBe('https://spcs.example/api/slack/events')
  })

  it('answers /healthz without touching assets or SPCS', async () => {
    const res = await run(new Request('https://edge.example/healthz'), env())
    expect(await res.text()).toBe('ok')
    expect(assets.fetch).not.toHaveBeenCalled()
    expect(vpc.fetch).not.toHaveBeenCalled()
  })
})
