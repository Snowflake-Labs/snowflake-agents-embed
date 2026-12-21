import { Hono } from 'hono'
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { decodeJwt } from 'jose'
import { authorizeEndpoint, registerOAuthRoutes, tokenEndpoint } from './oauth-routes.js'
import { getSession, getTicket, handleKeyFor, resetOAuthBroker } from './oauth-broker.js'
import type { OAuthRoutesConfig } from './oauth-routes.js'

function testConfig(overrides: Partial<OAuthRoutesConfig> = {}): OAuthRoutesConfig {
  return {
    snowflakeAccount: 'acct',
    oauth: { clientId: 'client-1', privateKeyPem: PRIVATE_KEY_PEM, redirectUri: 'https://edge.example/oauth/callback' },
    ...overrides,
  }
}

// A real PKCS8 RSA key generated once for tests only — never used against real Snowflake.
let PRIVATE_KEY_PEM = ''

function buildApp(config: OAuthRoutesConfig): Hono {
  const app = new Hono()
  registerOAuthRoutes(app, config, { userField: 'hostUser', userLabel: 'Host user' })
  return app
}

describe('oauth routes', () => {
  beforeEach(async () => {
    resetOAuthBroker()
    if (!PRIVATE_KEY_PEM) {
      const { generateKeyPair, exportPKCS8 } = await import('jose')
      const { privateKey } = await generateKeyPair('RS256')
      PRIVATE_KEY_PEM = await exportPKCS8(privateKey)
    }
  })
  afterEach(() => {
    resetOAuthBroker()
    vi.unstubAllGlobals()
  })

  const SECRET = 'a'.repeat(40)
  const HANDLE = handleKeyFor(SECRET)

  async function init(app: Hono, handle = HANDLE): Promise<string> {
    const res = await app.request('/oauth/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle }),
    })
    expect(res.status).toBe(200)
    return ((await res.json()) as { ticket: string }).ticket
  }

  async function start(app: Hono, ticket: string): Promise<{ res: Response; cookie: string }> {
    const res = await app.request(`/oauth/start?ticket=${ticket}`, { redirect: 'manual' })
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
    return { res, cookie }
  }

  const post = (app: Hono, path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  const callback = (app: Hono, ticket: string, cookie: string, code = 'the-code') =>
    app.request(`/oauth/callback?code=${code}&state=${ticket}`, { headers: cookie ? { Cookie: cookie } : {} })

  /** The one-time code the completion page hands to its opener. */
  async function completionCode(res: Response): Promise<string> {
    const html = await res.text()
    const code = /data-code="([A-Za-z0-9_-]+)"/.exec(html)?.[1]
    expect(code).toBeTruthy()
    return code!
  }

  const tokenResponse = (extra: Record<string, unknown> = {}) =>
    new Response(JSON.stringify({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 600, ...extra }), { status: 200 })

  it('POST /oauth/init rejects a malformed handle', async () => {
    const app = buildApp(testConfig())
    expect((await post(app, '/oauth/init', { handle: 'short' })).status).toBe(400)
    expect((await post(app, '/oauth/init', {})).status).toBe(400)
  })

  it('POST /oauth/init refuses a second flow for the same handle', async () => {
    const app = buildApp(testConfig())
    await init(app)
    expect((await post(app, '/oauth/init', { handle: HANDLE })).status).toBe(409)
  })

  it('GET /oauth/start rejects a missing ticket and 404s an unknown one', async () => {
    const app = buildApp(testConfig())
    expect((await app.request('/oauth/start')).status).toBe(400)
    expect((await app.request('/oauth/start?ticket=unknownticket12345')).status).toBe(404)
  })

  it('GET /oauth/start redirects with the server ticket as state and sets an HttpOnly bind cookie', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    const { res } = await start(app, ticket)
    expect(res.status).toBe(302)
    const location = new URL(res.headers.get('location')!)
    expect(location.origin).toBe('https://acct.snowflakecomputing.com')
    expect(location.pathname).toBe('/oauth/authorize')
    expect(location.searchParams.get('state')).toBe(ticket)
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
    expect(location.searchParams.get('client_id')).toBe('client-1')
    expect(location.searchParams.get('scope')).toBe('refresh_token session:role-any')
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i)
    expect(res.headers.get('set-cookie')).toMatch(/Secure/i)
  })

  it('GET /oauth/start requests the configured fixed role instead of role-any', async () => {
    const base = testConfig()
    const app = buildApp(testConfig({ oauth: { ...base.oauth!, role: 'AGENT_ROLE' } }))
    const { res } = await start(app, await init(app))
    expect(new URL(res.headers.get('location')!).searchParams.get('scope')).toBe('refresh_token session:role:AGENT_ROLE')
  })

  it('GET /oauth/start refuses to start the same ticket twice', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    await start(app, ticket)
    expect((await app.request(`/oauth/start?ticket=${ticket}`, { redirect: 'manual' })).status).toBe(409)
  })

  it('callback exchanges the code on the hyphenated host and stores the session under the handle hash', async () => {
    const app = buildApp(testConfig({ snowflakeAccount: 'myorg-myaccount' }))
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    const verifier = getTicket(ticket)!.verifier
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://myorg-myaccount.snowflakecomputing.com/oauth/token-request')
      const body = new URLSearchParams(init.body as string)
      expect(decodeJwt(body.get('client_assertion')!).aud).toBe(url)
      expect(body.get('grant_type')).toBe('authorization_code')
      expect(body.get('code_verifier')).toBe(verifier)
      return tokenResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await callback(app, ticket, cookie)
    expect(res.status).toBe(200)
    // Staged only: usable once the opener redeems the completion code.
    expect(getSession(HANDLE)).toBeUndefined()
    expect((await post(app, '/oauth/poll', { sid: SECRET, code: await completionCode(res) })).status).toBe(200)
    expect(getSession(HANDLE)?.accessToken).toBe('at-1')
    expect(getSession(HANDLE)?.refreshToken).toBe('rt-1')
  })

  it('the completion page posts its code only to an opener on its own origin, via a same-origin script', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse()))
    const res = await callback(app, ticket, cookie)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const html = await res.text()
    expect(html).toContain('<script src="/oauth/complete.js"></script>')
    expect(html).toContain('Return to the app that started sign-in.')
    expect(html).not.toMatch(/<script>/)
    const script = await app.request('/oauth/complete.js')
    expect(script.headers.get('content-type')).toMatch(/^text\/javascript/)
    const js = await script.text()
    expect(js).toContain('window.opener')
    expect(js).toContain('postMessage({ type: \'agents-embed-oauth-complete\', code: code }, window.location.origin)')
    expect(js).not.toContain("'*'")
  })

  it('SESSION SWAP: a victim completing an attacker-initiated ticket gives the attacker nothing to poll', async () => {
    const app = buildApp(testConfig())
    // The attacker picks S and calls /oauth/init outside any browser.
    const ticket = await init(app)
    // The phished victim opens /oauth/start?ticket=T, signs in, and lands on the completion page with
    // no opener (or an opener on another origin), so the code never leaves the victim's window.
    const { cookie } = await start(app, ticket)
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse()))
    expect((await callback(app, ticket, cookie)).status).toBe(200)
    // The attacker polls with S alone: never done, and the staged sign-in expires unredeemed.
    for (let i = 0; i < 3; i++) expect(await (await post(app, '/oauth/poll', { sid: SECRET })).json()).toEqual({ done: false })
    expect((await post(app, '/oauth/refresh', { sid: SECRET })).status).toBe(404)
    // A guessed code fails and burns the staged sign-in.
    expect((await post(app, '/oauth/poll', { sid: SECRET, code: 'g'.repeat(43) })).status).toBe(404)
    expect((await post(app, '/oauth/poll', { sid: SECRET })).status).toBe(404)
    expect(getSession(HANDLE)).toBeUndefined()
  })

  it('the completion code is single-use, bound to its sid, and expires after 120 s', async () => {
    const app = buildApp(testConfig())
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse()))
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    const code = await completionCode(await callback(app, ticket, cookie))
    // Another sid cannot redeem it.
    expect((await post(app, '/oauth/poll', { sid: 'z'.repeat(40), code })).status).toBe(404)
    expect((await post(app, '/oauth/poll', { sid: SECRET, code })).status).toBe(200)
    // Redeemed: the session stays usable with the sid alone, and the code is gone.
    expect(await (await post(app, '/oauth/poll', { sid: SECRET })).json()).toMatchObject({ done: true })
    expect(await (await post(app, '/oauth/poll', { sid: SECRET, code })).json()).toMatchObject({ done: true })

    resetOAuthBroker()
    vi.useFakeTimers()
    try {
      const t2 = await init(app)
      const s2 = await start(app, t2)
      const late = await completionCode(await callback(app, t2, s2.cookie))
      vi.advanceTimersByTime(121_000)
      expect((await post(app, '/oauth/poll', { sid: SECRET, code: late })).status).toBe(404)
      expect(getSession(HANDLE)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('POST /oauth/poll rejects a malformed code', async () => {
    const app = buildApp(testConfig())
    await init(app)
    expect((await post(app, '/oauth/poll', { sid: SECRET, code: 'short' })).status).toBe(400)
    expect((await post(app, '/oauth/poll', { sid: SECRET, code: 42 })).status).toBe(400)
  })

  it('FIXATION: callback without the initiating browser cookie is rejected and no session is created', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    await start(app, ticket)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const res = await callback(app, ticket, '')
    expect(res.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getSession(HANDLE)).toBeUndefined()
    expect(getTicket(ticket)).toBeUndefined()
  })

  it('FIXATION: an attacker-chosen state cannot be completed because tickets are server-minted', async () => {
    const app = buildApp(testConfig())
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const res = await callback(app, 'attacker-chosen-state-1234', 'agents_oauth_bind=whatever')
    expect(res.status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('callback surfaces upstream errors and does not create a session', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 400 })))
    const res = await callback(app, ticket, cookie, 'bad-code')
    expect(res.status).toBe(502)
    expect(getSession(HANDLE)).toBeUndefined()
  })

  it('derives lowercase hyphenated oauth hosts from the account', () => {
    expect(tokenEndpoint('MYORG-MYACCOUNT')).toBe('https://myorg-myaccount.snowflakecomputing.com/oauth/token-request')
    expect(authorizeEndpoint('Org_Acct')).toBe('https://org-acct.snowflakecomputing.com/oauth/authorize')
  })

  it('callback logs the upstream token-request error without leaking tokens', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: 'invalid_client', error_description: 'bad assertion' }), { status: 401 })))
    expect((await callback(app, ticket, cookie, 'bad-code')).status).toBe(502)
    expect(spy).toHaveBeenCalledWith('oauth token-request failed: "https://acct.snowflakecomputing.com/oauth/token-request" grant=authorization_code 401 invalid_client bad assertion')
    spy.mockRestore()
  })

  it('uses Basic client_secret auth instead of a client assertion when configured', async () => {
    const base = testConfig()
    const app = buildApp(testConfig({ oauth: { clientId: 'client-1', clientSecret: 's3cret', redirectUri: base.oauth!.redirectUri } }))
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = new URLSearchParams(init.body as string)
      expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('client-1:s3cret').toString('base64')}`)
      expect(body.has('client_secret')).toBe(false)
      expect(body.has('client_assertion')).toBe(false)
      return tokenResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    expect((await callback(app, ticket, cookie)).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('callback rejects a token response with no refresh_token', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse({ refresh_token: undefined })))
    expect((await callback(app, ticket, cookie)).status).toBe(502)
    expect(getSession(HANDLE)).toBeUndefined()
  })

  it('callback with a provider error drops the ticket and does not echo the error', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const res = await app.request(`/oauth/callback?error=%3Cscript%3E&state=${ticket}`)
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain('script')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getTicket(ticket)).toBeUndefined()
  })

  it('POST /oauth/poll reports pending, then done, then 404 for unknown secrets', async () => {
    const app = buildApp(testConfig())
    const ticket = await init(app)
    expect(await (await post(app, '/oauth/poll', { sid: SECRET })).json()).toEqual({ done: false })

    const { cookie } = await start(app, ticket)
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse()))
    const code = await completionCode(await callback(app, ticket, cookie))
    expect(await (await post(app, '/oauth/poll', { sid: SECRET })).json()).toEqual({ done: false })
    const done = await (await post(app, '/oauth/poll', { sid: SECRET, code })).json() as { done: boolean; expiresIn: number }
    expect(done.done).toBe(true)
    // The edge caps its session at this; it tracks the access token, not the refresh token.
    expect(done.expiresIn).toBeGreaterThan(0)
    expect(done.expiresIn).toBeLessThanOrEqual(3600)

    expect((await post(app, '/oauth/poll', { sid: 'b'.repeat(40) })).status).toBe(404)
    expect((await post(app, '/oauth/poll', { sid: 'short' })).status).toBe(400)
  })

  async function signedIn(app: Hono): Promise<void> {
    const ticket = await init(app)
    const { cookie } = await start(app, ticket)
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse({ access_token: 'old-at', refresh_token: 'old-rt' })))
    const code = await completionCode(await callback(app, ticket, cookie))
    expect((await post(app, '/oauth/poll', { sid: SECRET, code })).status).toBe(200)
  }

  it('POST /oauth/refresh exchanges the stored refresh_token and overwrites both tokens', async () => {
    const app = buildApp(testConfig())
    await signedIn(app)
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = new URLSearchParams(init.body as string)
      expect(body.get('grant_type')).toBe('refresh_token')
      expect(body.get('refresh_token')).toBe('old-rt')
      return tokenResponse({ access_token: 'new-at', refresh_token: 'new-rt' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await post(app, '/oauth/refresh', { sid: SECRET })
    expect(res.status).toBe(200)
    expect(getSession(HANDLE)?.accessToken).toBe('new-at')
    expect(getSession(HANDLE)?.refreshToken).toBe('new-rt')
  })

  it('POST /oauth/refresh keeps the previous refresh_token when upstream omits one', async () => {
    const app = buildApp(testConfig())
    await signedIn(app)
    vi.stubGlobal('fetch', vi.fn(async () => tokenResponse({ access_token: 'new-at', refresh_token: undefined })))
    expect((await post(app, '/oauth/refresh', { sid: SECRET })).status).toBe(200)
    expect(getSession(HANDLE)?.refreshToken).toBe('old-rt')
  })

  it('POST /oauth/refresh drops the session and 401s when the upstream refresh fails', async () => {
    const app = buildApp(testConfig())
    await signedIn(app)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 400 })))
    expect((await post(app, '/oauth/refresh', { sid: SECRET })).status).toBe(401)
    expect(getSession(HANDLE)).toBeUndefined()
  })

  it('POST /oauth/refresh 404s for an unknown secret', async () => {
    const app = buildApp(testConfig())
    expect((await post(app, '/oauth/refresh', { sid: 'c'.repeat(40) })).status).toBe(404)
  })
})
