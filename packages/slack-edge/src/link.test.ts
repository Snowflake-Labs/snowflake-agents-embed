import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose'
import type { KvLike } from '@snowflake-agents-embed/edge-core/account-link'
import { handleLinkCallback, handleLinkStart, handleSlackCallback, STATE_COOKIE, type SlackEdgeDeps } from './link'
import { handleSessionRedeem, openSlackSession, slackLink } from './session'
import type { SlackEdgeEnv } from './proxy'
import type { FetchFn } from './idp'

const SECRET = 'e'.repeat(40)
const LINK_SECRET = 'l'.repeat(40)
const ID = { t: 'T1', u: 'U1' }

function memKv(): KvLike {
  const m = new Map<string, string>()
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
  }
}

let privateKey: CryptoKey
let jwks: JWTVerifyGetKey
let kv: KvLike
let fetchFn: ReturnType<typeof vi.fn<FetchFn>>
let claims: Record<string, unknown>
let idpBody: Record<string, unknown>

beforeAll(async () => {
  const pair = await generateKeyPair('RS256')
  privateKey = pair.privateKey as CryptoKey
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }] })
})

beforeEach(() => {
  kv = memKv()
  claims = { 'https://slack.com/team_id': 'T1', 'https://slack.com/user_id': 'U1', name: 'Ann' }
  idpBody = { access_token: 'at', expires_in: 600, refresh_token: 'rt' }
  fetchFn = vi.fn<FetchFn>(async (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if (url === 'https://slack.com/api/openid.connect.token') {
      const nonce = (fetchFn as unknown as { nonce?: string }).nonce
      const idToken = await new SignJWT({ ...claims, ...(nonce ? { nonce } : {}) })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer('https://slack.com')
        .setAudience('slack-client')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)
      return Response.json({ ok: true, id_token: idToken })
    }
    if (url.endsWith('/oauth/token-request')) {
      expect(new URLSearchParams(init?.body as string).get('code_verifier')).toBeTruthy()
      return Response.json(idpBody)
    }
    return new Response('not found', { status: 404 })
  })
})

function env(overrides: Partial<SlackEdgeEnv> = {}): SlackEdgeEnv {
  return {
    SPCS_BASE: 'https://spcs.example',
    SPCS_PAT: 'pat',
    SLACK_AUTH_MODE: 'snowflake-oauth',
    SLACK_CLIENT_ID: 'slack-client',
    SLACK_CLIENT_SECRET: 'slack-secret',
    SLACK_TEAM_ID: 'T1',
    EDGE_SESSION_SECRET: SECRET,
    EDGE_PUBLIC_URL: 'https://edge.example',
    BOT_LINK_SECRET: LINK_SECRET,
    BOT_LINKS: kv,
    SNOWFLAKE_ACCOUNT_URL: 'https://acct.snowflakecomputing.com',
    SNOWFLAKE_OAUTH_CLIENT_ID: 'sf-id',
    SNOWFLAKE_OAUTH_CLIENT_SECRET: 'sf-secret',
    ...overrides,
  }
}

const deps = (): SlackEdgeDeps => ({ fetch: (i, init) => fetchFn(i, init), slackJwks: jwks })

const cookieOf = (res: Response) => (res.headers.get('Set-Cookie') ?? '').split(';')[0]

/** Follows a redirect back to the edge as the IdP would, with the state and the cookie. */
function back(path: string, prev: Response, extra: Record<string, string> = { code: 'auth-code' }) {
  const state = new URL(prev.headers.get('Location') as string).searchParams.get('state') as string
  const q = new URLSearchParams({ state, ...extra })
  return new Request(`https://edge.example${path}?${q}`, { headers: { Cookie: cookieOf(prev) } })
}

async function start(e = env(), query?: string) {
  const code = await slackLink.mintLinkCode(ID, LINK_SECRET)
  const res = await handleLinkStart(new Request(`https://edge.example/link/start?${query ?? `code=${encodeURIComponent(code)}`}`), e, deps())
  if (res.status === 302) {
    ;(fetchFn as unknown as { nonce?: string }).nonce = new URL(res.headers.get('Location') as string).searchParams.get('nonce') ?? undefined
  }
  return res
}

describe('/link/start', () => {
  it('redirects to Sign in with Slack with the state cookie', async () => {
    const res = await start()
    expect(res.status).toBe(302)
    const loc = new URL(res.headers.get('Location') as string)
    expect(loc.origin + loc.pathname).toBe('https://slack.com/openid/connect/authorize')
    expect(loc.searchParams.get('scope')).toBe('openid')
    expect(loc.searchParams.get('team')).toBe('T1')
    expect(loc.searchParams.get('redirect_uri')).toBe('https://edge.example/link/slack/callback')
    expect(loc.searchParams.get('nonce')).toBeTruthy()
    const cookie = res.headers.get('Set-Cookie') as string
    expect(cookie).toMatch(new RegExp(`^${STATE_COOKIE}=`))
    expect(cookie).toContain('Path=/link; HttpOnly; Secure; SameSite=Lax')
  })

  it('400s an invalid code, and a service mode without app=1', async () => {
    const bad = await handleLinkStart(new Request('https://edge.example/link/start?code=junk'), env(), deps())
    expect(bad.status).toBe(400)
    expect(await bad.text()).toContain('Link expired')
    expect((await start(env({ SLACK_AUTH_MODE: 'pat' }))).status).toBe(400)
  })

  it('500s when misconfigured', async () => {
    expect((await start(env({ SLACK_CLIENT_ID: undefined }))).status).toBe(500)
    expect((await start(env({ BOT_LINKS: undefined }))).status).toBe(500)
    expect((await start(env({ SLACK_AUTH_MODE: 'bogus' }))).status).toBe(500)
    expect((await start(env({ SLACK_TEAM_ID: undefined }), 'app=1')).status).toBe(500)
  })
})

describe('bot link flow', () => {
  it('links the Slack user to Snowflake and uses up the code', async () => {
    const s1 = await start()
    const s2 = await handleSlackCallback(back('/link/slack/callback', s1), env(), deps())
    expect(s2.status).toBe(302)
    const idp = new URL(s2.headers.get('Location') as string)
    expect(idp.origin + idp.pathname).toBe('https://acct.snowflakecomputing.com/oauth/authorize')
    expect(idp.searchParams.get('redirect_uri')).toBe('https://edge.example/link/callback')
    const done = await handleLinkCallback(back('/link/callback', s2), env(), deps())
    expect(done.status).toBe(200)
    expect(await done.text()).toContain('Linked')
    expect(done.headers.get('Set-Cookie')).toContain('Max-Age=0')
    expect(await slackLink.hasLink(kv, ID, LINK_SECRET)).toBe(true)

    const replay = await handleLinkCallback(back('/link/callback', s2), env(), deps())
    expect(replay.status).toBe(400)
    expect(await replay.text()).toContain('already used')
  })

  it('403s a Slack user or workspace other than the code names', async () => {
    claims['https://slack.com/user_id'] = 'U2'
    expect((await handleSlackCallback(back('/link/slack/callback', await start()), env(), deps())).status).toBe(403)
    claims['https://slack.com/user_id'] = 'U1'
    claims['https://slack.com/team_id'] = 'T2'
    expect((await handleSlackCallback(back('/link/slack/callback', await start()), env(), deps())).status).toBe(403)
  })

  it('401s a wrong nonce or an unverifiable id_token', async () => {
    const s1 = await start()
    ;(fetchFn as unknown as { nonce?: string }).nonce = 'other'
    expect((await handleSlackCallback(back('/link/slack/callback', s1), env(), deps())).status).toBe(401)
    const s2 = await start()
    expect((await handleSlackCallback(back('/link/slack/callback', s2), env({ SLACK_CLIENT_ID: 'other' }), deps())).status).toBe(401)
  })

  it('400s a bad state, a missing cookie, a cancelled sign-in; 502s a Slack token failure', async () => {
    const s1 = await start()
    const wrongState = new Request('https://edge.example/link/slack/callback?state=x&code=c', { headers: { Cookie: cookieOf(s1) } })
    expect((await handleSlackCallback(wrongState, env(), deps())).status).toBe(400)
    const noCookie = new Request(back('/link/slack/callback', s1).url)
    expect((await handleSlackCallback(noCookie, env(), deps())).status).toBe(400)
    expect((await handleSlackCallback(back('/link/slack/callback', s1, { error: 'access_denied' }), env(), deps())).status).toBe(400)
    fetchFn.mockResolvedValueOnce(Response.json({ ok: false, error: 'invalid_code' }))
    expect((await handleSlackCallback(back('/link/slack/callback', s1), env(), deps())).status).toBe(502)
    // The Slack-step cookie does not open the IdP step.
    expect((await handleLinkCallback(back('/link/callback', s1), env(), deps())).status).toBe(400)
  })

  it('502s an IdP exchange failure or a missing refresh token, without linking', async () => {
    const s2 = await handleSlackCallback(back('/link/slack/callback', await start()), env(), deps())
    idpBody = { access_token: 'at' }
    const res = await handleLinkCallback(back('/link/callback', s2), env(), deps())
    expect(res.status).toBe(502)
    expect(await res.text()).toContain('refresh token')
    idpBody = { error: 'invalid_grant' }
    expect((await handleLinkCallback(back('/link/callback', s2), env(), deps())).status).toBe(502)
    expect((await handleLinkCallback(back('/link/callback', s2, { error: 'denied' }), env(), deps())).status).toBe(400)
    expect(await slackLink.hasLink(kv, ID, LINK_SECRET)).toBe(false)
  })
})

describe('SPA sign-in (app=1)', () => {
  // The redirect carries only a one-time code; redeeming it yields the session.
  const sessionFrom = async (res: Response, e: SlackEdgeEnv = env()) => {
    const loc = res.headers.get('Location') as string
    expect(loc.startsWith('/#code=')).toBe(true)
    const code = new URLSearchParams(loc.slice(2)).get('code') as string
    expect(await openSlackSession(code, SECRET)).toBeNull()
    const redeem = () => handleSessionRedeem(new Request('https://edge.example/session/redeem', {
      method: 'POST', headers: { Origin: 'https://edge.example' }, body: JSON.stringify({ code }),
    }), e)
    const r = await redeem()
    expect(r.status).toBe(200)
    const body = (await r.json()) as { session: string; expiresIn: number }
    expect(body.expiresIn).toBeGreaterThan(0)
    expect((await redeem()).status).toBe(401)
    return openSlackSession(body.session, SECRET)
  }

  it('links then mints an edge session in a per-user mode', async () => {
    const s2 = await handleSlackCallback(back('/link/slack/callback', await start(env(), 'app=1')), env(), deps())
    expect(new URL(s2.headers.get('Location') as string).hostname).toBe('acct.snowflakecomputing.com')
    const done = await handleLinkCallback(back('/link/callback', s2), env(), deps())
    expect(done.status).toBe(302)
    expect(await sessionFrom(done)).toMatchObject({ ...ID, n: 'Ann' })
  })

  it('skips the IdP when already linked', async () => {
    await slackLink.saveLink(kv, ID, { rt: 'rt', at: 'at', atExp: 0 }, LINK_SECRET)
    const res = await handleSlackCallback(back('/link/slack/callback', await start(env(), 'app=1')), env(), deps())
    expect(await sessionFrom(res)).toMatchObject(ID)
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0')
  })

  it('mints directly in a service mode, for any user in the workspace', async () => {
    claims['https://slack.com/user_id'] = 'U9'
    const e = env({ SLACK_AUTH_MODE: 'pat', BOT_LINKS: undefined, BOT_LINK_SECRET: undefined })
    const res = await handleSlackCallback(back('/link/slack/callback', await start(e, 'app=1')), e, deps())
    expect(await sessionFrom(res, e)).toMatchObject({ t: 'T1', u: 'U9' })
    expect((await handleLinkCallback(new Request('https://edge.example/link/callback'), e, deps())).status).toBe(400)
  })

  it('403s another workspace', async () => {
    claims['https://slack.com/team_id'] = 'T2'
    expect((await handleSlackCallback(back('/link/slack/callback', await start(env(), 'app=1')), env(), deps())).status).toBe(403)
  })
})
