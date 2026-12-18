// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { createEdgeSessionCodec } from '@snowflake-agents-embed/edge-core/edge-session'
import { route } from './proxy'
import { handleOAuthSession, handleServiceSession, openSigmaSession, signSigmaSession } from './session'

const SECRET = 's'.repeat(48)
const ORIGIN = 'https://customer.sigma.example'
const env = {
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  ALLOWED_ORIGIN: ORIGIN,
  EDGE_SESSION_SECRET: SECRET,
}
const oauthEnv = { ...env, SIGMA_AUTH_MODE: 'snowflake-oauth' }
const patEnv = { ...env, SIGMA_AUTH_MODE: 'pat' }

const post = (path: string, body = '{}', headers: Record<string, string> = { Origin: ORIGIN }) =>
  new Request(`https://edge.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })

let upstream: ReturnType<typeof vi.fn>
beforeEach(() => {
  upstream = vi.fn(async () => Response.json({ done: true, expiresIn: 600 }))
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => vi.unstubAllGlobals())

describe('session codec', () => {
  it('round-trips both claim shapes and rejects a Teams session under the same secret', async () => {
    const o = await signSigmaSession({ m: 'oauth', sid: 'abc' }, SECRET)
    expect(await openSigmaSession(o, SECRET)).toEqual({ m: 'oauth', sid: 'abc' })
    const s = await signSigmaSession({ m: 'svc', origin: ORIGIN }, SECRET)
    expect(await openSigmaSession(s, SECRET)).toEqual({ m: 'svc', origin: ORIGIN })
    // Same claim shape under the Teams key derivation: a different salt must not open.
    const teamsCodec = createEdgeSessionCodec<{ sid: string }>({
      issuer: 'agents-embed-teams-edge',
      salt: 'agents-embed-teams-edge',
      encode: (c) => ({ m: 'oauth', sft: c.sid }),
      decode: () => null,
    })
    const teams = await teamsCodec.sign({ sid: 'abc' }, SECRET)
    expect(await openSigmaSession(teams, SECRET)).toBeNull()
  })

  it('pins issuer, salt and info so a deploy cannot silently invalidate live sessions', async () => {
    const pinned = createEdgeSessionCodec<{ sid: string }>({
      issuer: 'agents-embed-sigma-edge',
      salt: 'agents-embed-sigma-edge',
      info: 'edge-session/v1',
      encode: (c) => ({ m: 'oauth', sft: c.sid }),
      decode: (p) => (p.m === 'oauth' && typeof p.sft === 'string' ? { sid: p.sft } : null),
    })
    expect(await openSigmaSession(await pinned.sign({ sid: 'abc' }, SECRET), SECRET)).toEqual({ m: 'oauth', sid: 'abc' })
    expect(await pinned.open(await signSigmaSession({ m: 'oauth', sid: 'xyz' }, SECRET), SECRET)).toEqual({ sid: 'xyz' })
  })

  it('does not open a Tableau-host session', async () => {
    const tableau = createEdgeSessionCodec<{ sid: string }>({
      issuer: 'agents-embed-tableau-edge',
      salt: 'agents-embed-tableau-edge',
      info: 'edge-session/v1',
      encode: (c) => ({ m: 'oauth', sft: c.sid }),
      decode: () => null,
    })
    expect(await openSigmaSession(await tableau.sign({ sid: 'abc' }, SECRET), SECRET)).toBeNull()
  })
})

describe('POST /session/oauth', () => {
  it('polls the broker with the sid and mints a session bounded by the token lifetime', async () => {
    const res = await handleOAuthSession(post('/session/oauth', JSON.stringify({ sid: 'sid-1' })), oauthEnv, defaultRuntime)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: string; expiresIn: number }
    expect(body.expiresIn).toBe(570)
    expect(await openSigmaSession(body.session, SECRET)).toEqual({ m: 'oauth', sid: 'sid-1' })
    const req = upstream.mock.calls[0][0] as Request
    expect(req.url).toBe('https://spcs.example/oauth/poll')
    expect(req.method).toBe('POST')
    expect(await req.json()).toEqual({ sid: 'sid-1' })
    expect(req.headers.get('Authorization')).toBe('Snowflake Token="pat"')
  })

  it('passes the popup completion code through to the broker poll and rejects a malformed one', async () => {
    const code = 'k'.repeat(43)
    const res = await handleOAuthSession(post('/session/oauth', JSON.stringify({ sid: 'sid-1', code })), oauthEnv, defaultRuntime)
    expect(res.status).toBe(200)
    expect(await (upstream.mock.calls[0][0] as Request).json()).toEqual({ sid: 'sid-1', code })
    for (const bad of ['short', 42, null, 'k'.repeat(200)]) {
      const r = await handleOAuthSession(post('/session/oauth', JSON.stringify({ sid: 'sid-1', code: bad })), oauthEnv, defaultRuntime)
      expect(r.status).toBe(400)
    }
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('answers 409 while pending, 410 for an unknown sid and maps other failures to 502', async () => {
    const cases: [Response, number][] = [
      [Response.json({ done: false }), 409],
      [Response.json({ error: 'Unknown sid' }, { status: 404 }), 410],
      [Response.json({ error: 'Bad request' }, { status: 400 }), 410],
      [new Response('boom', { status: 500 }), 502],
      [new Response('not json'), 502],
    ]
    for (const [reply, status] of cases) {
      upstream.mockResolvedValueOnce(reply)
      const res = await handleOAuthSession(post('/session/oauth', JSON.stringify({ sid: 'x' })), oauthEnv, defaultRuntime)
      expect(res.status).toBe(status)
      expect(await res.json()).not.toHaveProperty('session')
    }
  })

  it('rejects a bad body, a foreign or null Origin, an oversize body and a service mode, before SPCS', async () => {
    expect((await handleOAuthSession(post('/session/oauth', 'nope'), oauthEnv, defaultRuntime)).status).toBe(400)
    expect((await handleOAuthSession(post('/session/oauth', '{"sid":1}'), oauthEnv, defaultRuntime)).status).toBe(400)
    for (const o of ['https://evil.example', 'null']) {
      const res = await handleOAuthSession(post('/session/oauth', '{"sid":"x"}', { Origin: o }), oauthEnv, defaultRuntime)
      expect(res.status).toBe(403)
    }
    const noOrigin = await handleOAuthSession(post('/session/oauth', '{"sid":"x"}', {}), oauthEnv, defaultRuntime)
    expect(noOrigin.status).toBe(403)
    const big = await handleOAuthSession(post('/session/oauth', JSON.stringify({ sid: 'x'.repeat(5000) })), oauthEnv, defaultRuntime)
    expect(big.status).toBe(413)
    expect((await handleOAuthSession(post('/session/oauth', '{"sid":"x"}'), patEnv, defaultRuntime)).status).toBe(409)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('500s without EDGE_SESSION_SECRET', async () => {
    const res = await handleOAuthSession(post('/session/oauth', '{"sid":"x"}'), { ...oauthEnv, EDGE_SESSION_SECRET: '' }, defaultRuntime)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Proxy misconfigured: missing EDGE_SESSION_SECRET' })
  })
})

describe('POST /session/service', () => {
  it('mints an origin-bound session in the service modes', async () => {
    for (const mode of ['pat', 'local-pat', 'keypair-service']) {
      const res = await handleServiceSession(post('/session/service'), { ...env, SIGMA_AUTH_MODE: mode })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { session: string; expiresIn: number }
      expect(body.expiresIn).toBe(3600)
      expect(await openSigmaSession(body.session, SECRET)).toEqual({ m: 'svc', origin: ORIGIN })
    }
    expect(upstream).not.toHaveBeenCalled()
  })

  it('refuses the OAuth modes and an unlisted Origin', async () => {
    expect((await handleServiceSession(post('/session/service'), oauthEnv)).status).toBe(409)
    expect((await handleServiceSession(post('/session/service', '{}', { Origin: 'https://evil.example' }), patEnv)).status).toBe(403)
    expect((await handleServiceSession(post('/session/service', '{}', { Origin: 'null' }), patEnv)).status).toBe(403)
  })
})

describe('route', () => {
  it('registers /session/* as POST-only edge routes', async () => {
    const res = await route(post('/session/service'), patEnv, defaultRuntime)
    expect(res?.status).toBe(200)
    const get = await route(new Request('https://edge.example/session/service'), patEnv, defaultRuntime)
    expect(get?.status).toBe(405)
  })
})
