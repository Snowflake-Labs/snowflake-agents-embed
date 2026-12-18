import { describe, expect, it } from 'vitest'
import type { KvLike } from '@snowflake-agents-embed/edge-core/account-link'
import { EDGE_SESSION_HEADER, handleSessionRedeem, handleSessionRefresh, mintRedeemCode, mintSlackSession, openSlackSession, REDEEM_CODE_TTL_S, SESSION_MAX_AGE_S, slackLink } from './session'

const SECRET = 'e'.repeat(40)
const LINK_SECRET = 'l'.repeat(40)
const now = Math.floor(Date.now() / 1000)

function memKv(): KvLike {
  const m = new Map<string, string>()
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
  }
}

const baseEnv = { SPCS_BASE: 'https://spcs.example', SPCS_PAT: 'pat', EDGE_SESSION_SECRET: SECRET, EDGE_PUBLIC_URL: 'https://edge.example' }

const refresh = (session: string | null, init: { origin?: string | null; body?: string } = {}) => {
  const headers: Record<string, string> = {}
  if (init.origin !== null) headers.Origin = init.origin ?? 'https://edge.example'
  if (session) headers[EDGE_SESSION_HEADER] = session
  return new Request('https://edge.example/session/refresh', { method: 'POST', headers, body: init.body ?? '' })
}

describe('mintSlackSession', () => {
  it('round-trips the claims and lives under an hour', async () => {
    const { session, expiresIn } = await mintSlackSession({ t: 'T1', u: 'U1', n: 'Ann', a: now }, SECRET)
    expect(expiresIn).toBeLessThanOrEqual(3600)
    expect(await openSlackSession(session, SECRET)).toEqual({ t: 'T1', u: 'U1', n: 'Ann', a: now })
    expect(await openSlackSession(session, 'x'.repeat(40))).toBeNull()
  })
})

describe('handleSessionRefresh (service mode)', () => {
  const env = { ...baseEnv, SLACK_AUTH_MODE: 'pat' }

  it('renews a valid session and keeps the sign-in time', async () => {
    const { session } = await mintSlackSession({ t: 'T1', u: 'U1', n: 'Ann', a: now - 100 }, SECRET)
    const res = await handleSessionRefresh(refresh(session), env)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: string; expiresIn: number; userName: string }
    expect(body.userName).toBe('Ann')
    expect((await openSlackSession(body.session, SECRET))?.a).toBe(now - 100)
  })

  it('refuses past the 12 hour cap', async () => {
    const { session } = await mintSlackSession({ t: 'T1', u: 'U1', a: now - SESSION_MAX_AGE_S - 1 }, SECRET)
    const res = await handleSessionRefresh(refresh(session), env)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'reauth_required' })
  })

  it('403s a missing, null or foreign Origin', async () => {
    const { session } = await mintSlackSession({ t: 'T1', u: 'U1', a: now }, SECRET)
    for (const origin of [null, 'null', 'https://evil.example']) {
      expect((await handleSessionRefresh(refresh(session, { origin }), env)).status).toBe(403)
    }
  })

  it('413s an oversize body and 401s a missing or bad session', async () => {
    const { session } = await mintSlackSession({ t: 'T1', u: 'U1', a: now }, SECRET)
    expect((await handleSessionRefresh(refresh(session, { body: 'x'.repeat(5000) }), env)).status).toBe(413)
    expect((await handleSessionRefresh(refresh(null), env)).status).toBe(401)
    expect((await handleSessionRefresh(refresh('garbage'), env)).status).toBe(401)
  })

  it('500s on an unknown mode or a missing secret', async () => {
    expect((await handleSessionRefresh(refresh(null), { ...env, SLACK_AUTH_MODE: 'nope' })).status).toBe(500)
    expect((await handleSessionRefresh(refresh(null), { ...env, EDGE_SESSION_SECRET: undefined })).status).toBe(500)
  })
})

describe('handleSessionRefresh (per-user mode)', () => {
  it('requires a live link', async () => {
    const kv = memKv()
    const env = { ...baseEnv, SLACK_AUTH_MODE: 'snowflake-oauth', BOT_LINKS: kv, BOT_LINK_SECRET: LINK_SECRET }
    const { session } = await mintSlackSession({ t: 'T1', u: 'U1', a: now }, SECRET)
    const res = await handleSessionRefresh(refresh(session), env)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'link_required' })
    await slackLink.saveLink(kv, { t: 'T1', u: 'U1' }, { rt: 'rt', at: 'at', atExp: now + 3600 }, LINK_SECRET)
    expect((await handleSessionRefresh(refresh(session), env)).status).toBe(200)
    expect((await handleSessionRefresh(refresh(session), { ...env, BOT_LINKS: undefined })).status).toBe(500)
    expect((await handleSessionRefresh(refresh(session), { ...env, BOT_LINK_SECRET: undefined })).status).toBe(500)
  })
})

describe('handleSessionRedeem', () => {
  const env = { ...baseEnv, SLACK_AUTH_MODE: 'pat' }
  const redeem = (body: string, origin: string | null = 'https://edge.example', e: Record<string, unknown> = env) =>
    handleSessionRedeem(new Request('https://edge.example/session/redeem', {
      method: 'POST', headers: origin ? { Origin: origin } : {}, body,
    }), e)

  it('trades a code for a session exactly once, spending it in BOT_LINKS when bound', async () => {
    const kv = memKv()
    const keys: string[] = []
    const put = kv.put
    kv.put = (k, v, o) => (keys.push(k), put(k, v, o))
    const e = { ...env, BOT_LINKS: kv }
    const code = await mintRedeemCode({ t: 'T1', u: 'U1', n: 'Ann', a: now }, SECRET)
    const res = await redeem(JSON.stringify({ code }), undefined, e)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: string; userName: string }
    expect(body.userName).toBe('Ann')
    expect(await openSlackSession(body.session, SECRET)).toEqual({ t: 'T1', u: 'U1', n: 'Ann', a: now })
    expect((await redeem(JSON.stringify({ code }), undefined, e)).status).toBe(401)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^jti:spa:/)
  })

  it('spends in memory without BOT_LINKS', async () => {
    const code = await mintRedeemCode({ t: 'T1', u: 'U1', a: now }, SECRET)
    expect((await redeem(JSON.stringify({ code }))).status).toBe(200)
    expect((await redeem(JSON.stringify({ code }))).status).toBe(401)
  })

  it('refuses a session in place of a code, bad bodies and foreign origins', async () => {
    const { session } = await mintSlackSession({ t: 'T1', u: 'U1', a: now }, SECRET)
    expect((await redeem(JSON.stringify({ code: session }))).status).toBe(401)
    expect((await redeem(JSON.stringify({ code: 7 }))).status).toBe(401)
    expect((await redeem('{')).status).toBe(400)
    expect((await redeem('x'.repeat(5000))).status).toBe(413)
    const code = await mintRedeemCode({ t: 'T1', u: 'U1', a: now }, SECRET)
    for (const origin of [null, 'null', 'https://evil.example']) expect((await redeem(JSON.stringify({ code }), origin)).status).toBe(403)
    expect((await redeem(JSON.stringify({ code }))).status).toBe(200)
    expect(REDEEM_CODE_TTL_S).toBe(60)
  })
})
