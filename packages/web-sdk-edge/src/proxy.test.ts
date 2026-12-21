// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { route } from './proxy'
import { handleServiceSession, openWebSdkSession, signWebSdkSession } from './session'
import { baseEnv, browser, mintRequest, PARENT, SECRET, type BrowserInit } from './test-helpers'

const patEnv = { ...baseEnv, WEB_SDK_AUTH_MODE: 'pat', WEB_SDK_SHARED_SECRET: 'shared-secret-value' }
const jwtEnv = { ...baseEnv }
let upstream: ReturnType<typeof vi.fn>

beforeEach(() => {
  upstream = vi.fn(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => vi.unstubAllGlobals())

const call = (req: Request, env: Record<string, string>) => route(req, env as never, defaultRuntime) as Promise<Response>
const api = (path: string, session: string | null, env: Record<string, string>, init: BrowserInit = {}) => {
  const headers = new Headers(init.headers)
  if (session) headers.set('X-Edge-Session', session)
  return call(browser(path, { ...init, headers }), env)
}
const sentHeaders = () => (upstream.mock.calls[0][0] as Request).headers
const svc = () => signWebSdkSession({ m: 'svc', po: PARENT }, SECRET)

describe('POST /session/service', () => {
  it('mints a session bound to the parent origin', async () => {
    const res = await call(mintRequest('/session/service', { parentOrigin: PARENT }), patEnv)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBe(3600)
    expect(await openWebSdkSession(session, SECRET)).toEqual({ m: 'svc', po: PARENT })
  })
  it('403s a cross-site caller, a missing Sec-Fetch-Site or an unlisted parent', async () => {
    const cases: [unknown, BrowserInit][] = [
      [{ parentOrigin: PARENT }, { origin: PARENT, site: 'cross-site' }],
      [{ parentOrigin: PARENT }, { site: null }],
      [{ parentOrigin: PARENT }, { origin: null }],
      [{ parentOrigin: 'https://evil.example' }, {}],
      [{ parentOrigin: 'null' }, {}],
      [{ parentOrigin: 7 }, {}],
      [{}, {}],
    ]
    for (const [body, init] of cases) {
      expect((await handleServiceSession(mintRequest('/session/service', body, init), patEnv as never)).status).toBe(403)
    }
  })
  it('400s a non-object body, 413s an oversized one and 500s without config', async () => {
    for (const body of ['nope', '[]', 'null']) {
      expect((await handleServiceSession(mintRequest('/session/service', body), patEnv as never)).status).toBe(400)
    }
    const big = { parentOrigin: PARENT, pad: 'a'.repeat(9000) }
    const tooBig = await handleServiceSession(mintRequest('/session/service', big), patEnv as never)
    expect(tooBig.status).toBe(413)
    expect(tooBig.headers.get('Connection')).toBe('close')
    const ok = { parentOrigin: PARENT }
    expect((await handleServiceSession(mintRequest('/s', ok), { ...patEnv, EDGE_SESSION_SECRET: '' } as never)).status).toBe(500)
    expect((await handleServiceSession(mintRequest('/s', ok), { ...patEnv, SPCS_PAT: '' } as never)).status).toBe(500)
  })
  it('is unavailable in a user-token mode and rejects GET', async () => {
    expect((await call(mintRequest('/session/service', { parentOrigin: PARENT }), jwtEnv)).status).toBe(409)
    expect((await call(browser('/session/service'), patEnv)).status).toBe(405)
  })
})

describe('GET /session/info', () => {
  it('reports the mode and history scope without a session', async () => {
    expect(await (await call(browser('/session/info'), patEnv)).json()).toEqual({ mode: 'pat', perUserHistory: false })
    expect(await (await call(browser('/session/info'), jwtEnv)).json()).toEqual({ mode: 'embedder-jwt', perUserHistory: true })
    expect((await call(browser('/session/info'), { ...patEnv, WEB_SDK_AUTH_MODE: 'bogus' })).status).toBe(500)
    expect((await call(browser('/session/info', { method: 'POST' }), patEnv)).status).toBe(405)
  })
})

describe('/api proxy', () => {
  it('serves /api/config without a session but nothing else', async () => {
    expect((await api('/api/config', null, patEnv)).status).toBe(200)
    expect((await api('/api/agents', null, patEnv)).status).toBe(401)
    expect(upstream).toHaveBeenCalledTimes(1)
  })
  it('adds X-Agents-Session in a service mode and drops client copies of edge-only headers', async () => {
    const session = await svc()
    const res = await api('/api/agents', session, patEnv, {
      headers: { 'X-Agents-Session': 'forged', 'X-Agents-Tenant': 'other', 'X-User-Access-Token': 'forged' },
    })
    expect(res.status).toBe(200)
    const h = sentHeaders()
    expect(h.get('X-Agents-Session')).toBe('shared-secret-value')
    expect(h.get('X-Agents-Tenant')).toBeNull()
    expect(h.get('X-User-Access-Token')).toBeNull()
    expect(h.get('X-Edge-Session')).toBeNull()
  })
  it('forwards a user session as X-User-Access-Token plus its tenant', async () => {
    const session = await signWebSdkSession({ m: 'jwt', tok: 'a.b.c', po: PARENT, tenant: 'acme' }, SECRET)
    const env = { ...jwtEnv, WEB_SDK_TENANTS: JSON.stringify({ acme: { role: 'ACME_R', agents: ['DB.S.A'] } }) }
    const res = await api('/api/agents', session, env, { headers: { 'X-Agents-Tenant': 'globex' } })
    expect(res.status).toBe(200)
    expect(sentHeaders().get('X-User-Access-Token')).toBe('a.b.c')
    expect(sentHeaders().get('X-Agents-Tenant')).toBe('acme')
    expect(sentHeaders().get('X-Agents-Session')).toBeNull()
  })
  it('sends no tenant header for a single-tenant session', async () => {
    const session = await signWebSdkSession({ m: 'jwt', tok: 'a.b.c', po: PARENT }, SECRET)
    await api('/api/agents', session, jwtEnv, { headers: { 'X-Agents-Tenant': 'globex' } })
    expect(sentHeaders().get('X-Agents-Tenant')).toBeNull()
  })
  it('401s a session from another mode, a garbage session or a delisted parent', async () => {
    const user = await signWebSdkSession({ m: 'jwt', tok: 'a.b.c', po: PARENT }, SECRET)
    const oidc = await signWebSdkSession({ m: 'oidc', tok: 'a.b.c', po: PARENT }, SECRET)
    expect((await api('/api/agents', user, patEnv)).status).toBe(401)
    expect((await api('/api/agents', oidc, jwtEnv)).status).toBe(401)
    expect((await api('/api/agents', await svc(), jwtEnv)).status).toBe(401)
    expect((await api('/api/agents', 'garbage', patEnv)).status).toBe(401)
    expect((await api('/api/agents', await svc(), { ...patEnv, ALLOWED_EMBED_ORIGINS: 'https://other.example' })).status).toBe(401)
    expect((await api('/api/agents', await svc(), { ...patEnv, EDGE_SESSION_SECRET: '' })).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('403s a cross-site caller even with a valid session', async () => {
    const session = await svc()
    expect((await api('/api/agents', session, patEnv, { origin: PARENT, site: 'cross-site' })).status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('404s the token prefix and leaves unknown paths to the static layer', async () => {
    expect((await api('/api/token', await svc(), patEnv)).status).toBe(404)
    expect(route(browser('/embed/'), patEnv as never, defaultRuntime)).toBeNull()
  })
})
