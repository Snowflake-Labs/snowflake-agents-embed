import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route, type PowerBiEdgeEnv } from './proxy'
import { openGatewaySession, openPowerBiSession } from './session'

const SECRET = 'x'.repeat(40)
const env: PowerBiEdgeEnv = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat-secret',
  EDGE_SESSION_SECRET: SECRET,
  AZURE_TENANT_ID: 'tenant',
  OBO_CLIENT_ID: 'client',
  OBO_CLIENT_SECRET: 's',
  SNOWFLAKE_SCOPE: 'api://sf/session:role-any',
  POWERBI_GATEWAY: '1',
}
let n = 0
const rt = (upstream = vi.fn(async (_r: Request) => Response.json({ ok: true }))): EdgeRuntime =>
  ({ upstreamFetch: upstream, clientIp: () => `10.0.0.${++n}`, requireBotVerify: false })
const post = (path: string, body?: unknown) =>
  new Request(`https://edge.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

function entra(status: number, data: unknown) {
  const f = vi.fn(async () => new Response(JSON.stringify(data), { status }))
  vi.stubGlobal('fetch', f)
  return f
}
const idToken = (c: object) => `h.${btoa(JSON.stringify(c))}.s`

afterEach(() => vi.unstubAllGlobals())

describe('gateway /session', () => {
  it('is 404 unless POWERBI_GATEWAY=1', async () => {
    const res = await route(post('/session/start'), { ...env, POWERBI_GATEWAY: undefined }, rt())!
    expect(res.status).toBe(404)
  })

  it('starts a device flow for the Snowflake scope', async () => {
    const f = entra(200, { device_code: 'dc', user_code: 'ABCD', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 })
    const res = await route(post('/session/start'), env, rt())!
    expect(await res.json()).toMatchObject({ deviceCode: 'dc', userCode: 'ABCD', interval: 5 })
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://login.microsoftonline.com/tenant/oauth2/v2.0/devicecode')
    expect(String(init.body)).toContain('client_id=client')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  it('rate limits /session/start per client IP before calling Entra', async () => {
    const f = entra(200, { device_code: 'dc', user_code: 'ABCD', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900 })
    const sameIp: EdgeRuntime = { ...rt(), clientIp: () => '203.0.113.77' }
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) statuses.push((await route(post('/session/start'), env, sameIp)!).status)
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true)
    const limited = await route(post('/session/start'), env, sameIp)!
    expect(statuses[10]).toBe(429)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(f).toHaveBeenCalledTimes(10)
    expect((await route(post('/session/start'), env, rt())!).status).toBe(200)
  })

  it('reports pending, then mints a gateway-only session that /api accepts', async () => {
    entra(400, { error: 'authorization_pending' })
    const pending = await route(post('/session/poll', { deviceCode: 'dc' }), env, rt())!
    expect(pending.status).toBe(202)

    entra(200, { access_token: 'sf-token', expires_in: 3600, scope: 'api://sf/session:role-any openid', id_token: idToken({ tid: 't1', oid: 'o1' }) })
    const ok = await route(post('/session/poll', { deviceCode: 'dc' }), env, rt())!
    const body = (await ok.json()) as { status: string; edgeSession: string }
    expect(body.status).toBe('ok')
    expect(JSON.stringify(body)).not.toContain('sf-token')
    expect(await openGatewaySession(body.edgeSession, SECRET)).toMatchObject({ tid: 't1', oid: 'o1', snowflakeToken: 'sf-token' })
    expect(await openPowerBiSession(body.edgeSession, SECRET)).toBeNull()

    const upstream = vi.fn(async (_r: Request) => Response.json({ ok: true }))
    const api = await route(new Request('https://edge.example/api/agents', { headers: { 'X-Edge-Session': body.edgeSession } }), env, rt(upstream))!
    expect(api.status).toBe(200)
    expect(upstream.mock.calls[0]![0].headers.get('X-Snowflake-User-Token') ?? 'present').toBeTruthy()
  })

  it('denies expired codes and rejects a missing scope grant', async () => {
    entra(400, { error: 'expired_token' })
    expect((await route(post('/session/poll', { deviceCode: 'dc' }), env, rt())!).status).toBe(403)
    entra(200, { access_token: 't', expires_in: 3600, scope: 'openid' })
    expect((await route(post('/session/poll', { deviceCode: 'dc' }), env, rt())!).status).toBe(403)
  })

  it('validates the poll body', async () => {
    expect((await route(post('/session/poll', {}), env, rt())!).status).toBe(400)
    expect((await route(post('/session/poll', { deviceCode: 'x'.repeat(5000) }), env, rt())!).status).toBe(400)
  })
})
