import { describe, expect, it, vi } from 'vitest'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { createEdgeSessionCodec } from '@snowflake-agents-embed/edge-core/edge-session'
import { route, type PowerBiEdgeEnv } from './proxy'
import { signPowerBiSession } from './session'

const otherHost = createEdgeSessionCodec<{ tid: string; oid: string; snowflakeToken: string }>({
  issuer: 'agents-embed-other-edge',
  salt: 'agents-embed-other-edge',
  info: 'edge-session/v1',
  encode: (c) => ({ tid: c.tid, oid: c.oid, sft: c.snowflakeToken }),
  decode: (p) => ({ tid: String(p.tid), oid: String(p.oid), snowflakeToken: String(p.sft) }),
})
import worker from './workers/index'

const SECRET = 'x'.repeat(40)
const env: PowerBiEdgeEnv = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat-secret',
  EDGE_SESSION_SECRET: SECRET,
  AZURE_TENANT_ID: 't',
  OBO_CLIENT_ID: 'c',
  OBO_CLIENT_SECRET: 's',
  SNOWFLAKE_SCOPE: 'scope',
}

function runtime(upstream = vi.fn(async (_r: Request) => Response.json({ ok: true }))) {
  const rt: EdgeRuntime = { upstreamFetch: upstream, clientIp: () => '1.2.3.4', requireBotVerify: false }
  return { rt, upstream }
}

const req = (path: string, init: RequestInit = {}) => new Request(`https://edge.example${path}`, init)

describe('powerbi-edge /api', () => {
  it('rejects requests without an edge session', async () => {
    const { rt, upstream } = runtime()
    const res = await route(req('/api/agents', { headers: { Origin: 'null' } }), env, rt)!
    expect(res.status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('rejects a session minted for another host', async () => {
    const { rt, upstream } = runtime()
    const teams = await otherHost.sign({ tid: 't', oid: 'o', snowflakeToken: 'tok' }, SECRET, 60)
    const res = await route(req('/api/agents', { headers: { 'X-Edge-Session': teams } }), env, rt)!
    expect(res.status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('accepts Origin: null with a valid session, injecting PAT and user token', async () => {
    const { rt, upstream } = runtime()
    const session = await signPowerBiSession({ tid: 't', oid: 'o', snowflakeToken: 'user-tok' }, SECRET, 60)
    const res = await route(
      req('/api/agents', {
        headers: { Origin: 'null', 'X-Edge-Session': session, 'X-User-Access-Token': 'spoofed' },
      }),
      env,
      rt,
    )!
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull()
    const sent = upstream.mock.calls[0]![0] as Request
    expect(sent.headers.get('Authorization')).toBe('Snowflake Token="pat-secret"')
    expect(sent.headers.get('X-User-Access-Token')).toBe('user-tok')
    expect(sent.headers.get('X-Edge-Session')).toBeNull()
  })

  it('fails closed without EDGE_SESSION_SECRET or SPCS config', async () => {
    const { rt } = runtime()
    expect((await route(req('/api/agents'), { ...env, EDGE_SESSION_SECRET: '' }, rt)!).status).toBe(500)
    expect((await route(req('/api/agents'), { ...env, SPCS_PAT: '' }, rt)!).status).toBe(500)
  })

  it('answers CORS preflight without a session', async () => {
    const { rt, upstream } = runtime()
    const res = await route(req('/api/agents', { method: 'OPTIONS' }), env, rt)!
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('X-Edge-Session')
    expect(upstream).not.toHaveBeenCalled()
    const ex = await route(req('/token/exchange', { method: 'OPTIONS' }), env, rt)!
    expect(ex.status).toBe(204)
  })

  it('404s the denied token prefix and ignores unknown paths', async () => {
    const { rt } = runtime()
    expect((await route(req('/api/token/x'), env, rt)!).status).toBe(404)
    expect(route(req('/index.html'), env, rt)).toBeNull()
  })

  it('exchange requires entraToken and carries CORS', async () => {
    const { rt } = runtime()
    const res = await route(
      req('/token/exchange', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }),
      env,
      rt,
    )!
    expect(res.status).toBe(400)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })
})

describe('shared-secret fallback', () => {
  const withSecret = { ...env, POWERBI_SHARED_SECRET: 'shared-secret-value' }
  it('proxies with the service PAT only when the secret matches', async () => {
    const { rt, upstream } = runtime()
    const res = await route(req('/api/agents', { headers: { 'X-Agents-Session': 'shared-secret-value' } }), withSecret, rt)!
    expect(res.status).toBe(200)
    const sent = upstream.mock.calls[0]![0] as Request
    expect(sent.headers.get('X-User-Access-Token')).toBeNull()
    expect(sent.headers.get('Authorization')).toBe('Snowflake Token="pat-secret"')
  })
  it('rejects a wrong or missing secret', async () => {
    const { rt, upstream } = runtime()
    expect((await route(req('/api/agents', { headers: { 'X-Agents-Session': 'nope' } }), withSecret, rt)!).status).toBe(401)
    expect((await route(req('/api/agents'), withSecret, rt)!).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('is off when no secret is configured', async () => {
    const { rt } = runtime()
    expect((await route(req('/api/agents', { headers: { 'X-Agents-Session': '' } }), env, rt)!).status).toBe(401)
  })
})

describe('worker entry', () => {
  it('fails closed when vpc mode has no binding', async () => {
    const res = await worker.fetch(req('/api/agents'), { ...env, SPCS_UPSTREAM: 'vpc' })
    expect(res.status).toBe(500)
  })

  it('404s unknown paths', async () => {
    const res = await worker.fetch(req('/nope'), env)
    expect(res.status).toBe(404)
  })

  it('routes through the VPC binding', async () => {
    const vpc = { fetch: vi.fn(async () => Response.json({ ok: 1 })) }
    const session = await signPowerBiSession({ tid: 't', oid: 'o', snowflakeToken: 'u' }, SECRET, 60)
    const res = await worker.fetch(req('/api/agents', { headers: { 'X-Edge-Session': session } }), {
      ...env,
      SPCS_UPSTREAM: 'vpc',
      SPCS_VPC: vpc,
    })
    expect(res.status).toBe(200)
    expect(vpc.fetch).toHaveBeenCalledOnce()
  })
})
