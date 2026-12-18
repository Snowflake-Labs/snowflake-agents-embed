// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { createApiHandler, forwardToSpcs, type SpcsProxyEnv } from './api-proxy'
import type { EdgeRuntime } from './runtime'

interface Env extends SpcsProxyEnv { HOST_SECRET?: string }
const env: Env = { SPCS_BASE: 'https://spcs.example.com', SPCS_PAT: 'pat-value', HOST_SECRET: 's' }
const ORIGIN = 'https://edge.example.com'

function runtime(response: () => Response = () => new Response('ok', { headers: { 'X-Internal': '1' } })) {
  const upstreamFetch = vi.fn(async (req: Request) => {
    if (req.body) await req.text()
    return response()
  })
  const rt: EdgeRuntime = { upstreamFetch, clientIp: () => null, requireBotVerify: true }
  return { rt, upstreamFetch }
}

const accept = async () => ({ userToken: 'user-tok' })

describe('createApiHandler', () => {
  it('names a missing required secret before anything else runs', async () => {
    const authenticate = vi.fn(accept)
    const handle = createApiHandler<Env>({ requiredSecrets: ['HOST_SECRET'], authenticate })
    const res = await handle(new Request(`${ORIGIN}/api/x`), { ...env, HOST_SECRET: '' }, runtime().rt)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Proxy misconfigured: missing HOST_SECRET' })
    expect(authenticate).not.toHaveBeenCalled()
  })

  it('404s the token prefix and 400s an uncanonical path', async () => {
    const { rt, upstreamFetch } = runtime()
    const handle = createApiHandler<Env>({ authenticate: accept })
    expect((await handle(new Request(`${ORIGIN}/api/token`), env, rt)).status).toBe(404)
    expect((await handle(new Request(`${ORIGIN}/api/%zz`), env, rt)).status).toBe(400)
    expect(upstreamFetch).not.toHaveBeenCalled()
  })

  it('403s a rejected origin without authenticating', async () => {
    const authenticate = vi.fn(accept)
    const handle = createApiHandler<Env>({ originPolicy: () => false, authenticate })
    const res = await handle(new Request(`${ORIGIN}/api/x`), env, runtime().rt)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Forbidden origin' })
    expect(authenticate).not.toHaveBeenCalled()
  })

  it('returns the authenticator rejection and never reaches SPCS', async () => {
    const { rt, upstreamFetch } = runtime()
    const handle = createApiHandler<Env>({ authenticate: async () => Response.json({ error: 'Unauthorized' }, { status: 401 }) })
    expect((await handle(new Request(`${ORIGIN}/api/x`), env, rt)).status).toBe(401)
    expect(upstreamFetch).not.toHaveBeenCalled()
  })

  it('forwards with the PAT, the user token and extra headers', async () => {
    const { rt, upstreamFetch } = runtime()
    const handle = createApiHandler<Env>({
      authenticate: async () => ({ userToken: 'user-tok', extraHeaders: { 'X-Agents-Session': 'edge-set' } }),
    })
    const res = await handle(
      new Request(`${ORIGIN}/api/x?q=1`, { headers: { 'X-Agents-Session': 'client-set' } }),
      env,
      rt,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Internal')).toBeNull()
    const req = upstreamFetch.mock.calls[0][0] as Request
    expect(req.url).toBe('https://spcs.example.com/api/x?q=1')
    expect(req.headers.get('Authorization')).toBe('Snowflake Token="pat-value"')
    expect(req.headers.get('X-User-Access-Token')).toBe('user-tok')
    expect(req.headers.get('X-Agents-Session')).toBe('edge-set')
  })

  it('413s a declared body over the cap before authenticating', async () => {
    const authenticate = vi.fn(accept)
    const handle = createApiHandler<Env>({ maxBodyBytes: () => 10, authenticate })
    const res = await handle(new Request(`${ORIGIN}/api/x`, { method: 'POST', body: 'x'.repeat(50), headers: { 'Content-Length': '50' } }), env, runtime().rt)
    expect(res.status).toBe(413)
    expect(res.headers.get('Connection')).toBe('close')
    expect(authenticate).not.toHaveBeenCalled()
  })

  it('413s a streamed body that crosses the cap', async () => {
    const handle = createApiHandler<Env>({ maxBodyBytes: () => 10, authenticate: accept })
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('x'.repeat(50)))
        c.close()
      },
    })
    const res = await handle(
      new Request(`${ORIGIN}/api/x`, { method: 'POST', body, duplex: 'half' } as RequestInit),
      env,
      runtime().rt,
    )
    expect(res.status).toBe(413)
    expect(res.headers.get('Connection')).toBe('close')
  })

  it('calls onUpstream with the raw response, but not for a redirect', async () => {
    const onUpstream = vi.fn()
    const handle = createApiHandler<Env>({ authenticate: async () => ({ onUpstream }) })
    await handle(new Request(`${ORIGIN}/api/x`), env, runtime().rt)
    expect((onUpstream.mock.calls[0][0] as Response).headers.get('X-Internal')).toBe('1')

    onUpstream.mockClear()
    const redirect = runtime(() => new Response(null, { status: 302, headers: { Location: 'https://x' } }))
    expect((await handle(new Request(`${ORIGIN}/api/x`), env, redirect.rt)).status).toBe(502)
    expect(onUpstream).not.toHaveBeenCalled()
  })

  it('lets decorate adjust the client response', async () => {
    const handle = createApiHandler<Env>({
      authenticate: accept,
      decorate: (res) => {
        const headers = new Headers(res.headers)
        headers.set('Vary', 'Origin')
        return new Response(res.body, { status: res.status, headers })
      },
    })
    expect((await handle(new Request(`${ORIGIN}/api/x`), env, runtime().rt)).headers.get('Vary')).toBe('Origin')
  })
})

describe('forwardToSpcs edge-only headers', () => {
  it('drops client-sent credential headers', async () => {
    const { rt, upstreamFetch } = runtime()
    const request = new Request(`${ORIGIN}/api/x`, {
      headers: {
        'X-User-Access-Token': 'a',
        'X-Agents-Session': 'b',
        'X-Link-Code': 'c',
        'X-Bot-Auth': 'd',
        'Content-Type': 'application/json',
      },
    })
    await forwardToSpcs({ request, env, rt })
    const req = upstreamFetch.mock.calls[0][0] as Request
    for (const h of ['X-User-Access-Token', 'X-Agents-Session', 'X-Link-Code', 'X-Bot-Auth']) {
      expect(req.headers.get(h)).toBeNull()
    }
    expect(req.headers.get('Content-Type')).toBe('application/json')
  })
})
