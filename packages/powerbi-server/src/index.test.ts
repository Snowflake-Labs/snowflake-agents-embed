import { describe, it, expect } from 'vitest'
import { buildApp, credentialsFor } from './index.js'
import { parseConfig } from './config.js'

const config = parseConfig({
  SNOWFLAKE_ACCOUNT: 'testacct',
  POWERBI_AUTH_MODE: 'entra-sso',
  POWERBI_ALLOW_WRITEBACK: '1',
  POWERBI_WRITEBACK_KINDS: 'applyFilter',
})

const PRESENT: Array<[string, string]> = [
  ['GET', '/healthz'],
  ['GET', '/api/config'],
  ['GET', '/api/agents'],
  ['POST', '/api/agent/run'],
  ['GET', '/api/threads'],
  ['POST', '/api/feedback'],
]
const ABSENT: Array<[string, string]> = [
  ['POST', '/api/agent/aggregate'],
  ['POST', '/api/bot/messages'],
  ['POST', '/api/token/exchange'],
]

describe('powerbi-server route table', () => {
  const app = buildApp(config)

  it.each(PRESENT)('serves %s %s', async (method, path) => {
    expect((await app.request(path, { method })).status).not.toBe(404)
  })

  it.each(ABSENT)('does not serve %s %s', async (method, path) => {
    expect((await app.request(path, { method })).status).toBe(404)
  })

  it('answers /healthz with a non-sensitive body and frame-ancestors none', async () => {
    const res = await app.request('/healthz')
    expect(await res.json()).toEqual({ ok: true })
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })

  it('rejects data routes without a forwarded token', async () => {
    expect((await app.request('/api/agents')).status).toBe(401)
  })

  it('answers the opaque-origin CORS preflight without credentials', async () => {
    const res = await app.request('/api/agent/run', {
      method: 'OPTIONS',
      headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-user-access-token,content-type' },
    })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull()
  })

  it('publishes the admin ceiling on /api/config', async () => {
    const res = await app.request('/api/config', { headers: { 'X-User-Access-Token': 'tok' } })
    const body = await res.json() as Record<string, unknown>
    expect(body).toMatchObject({ allowWriteback: true, writebackKinds: ['applyFilter'] })
  })
})

describe('credentialsFor', () => {
  const ctx = (token?: string) => ({ req: { header: () => token } }) as never
  const pat = parseConfig({ SNOWFLAKE_ACCOUNT: 'a', POWERBI_AUTH_MODE: 'local-pat' })

  it('pat modes fall back to the service PAT when no user token is forwarded', async () => {
    expect(await credentialsFor(pat, 'svc').resolve(ctx())).toEqual({ token: 'svc', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
    expect(await credentialsFor(pat, 'svc').resolve(ctx('user'))).toMatchObject({ token: 'user' })
    expect(await credentialsFor(pat, undefined).resolve(ctx())).toMatchObject({ status: 401 })
  })

  it('entra-sso never falls back', async () => {
    expect(await credentialsFor(config, 'svc').resolve(ctx())).toMatchObject({ status: 401 })
  })
})
