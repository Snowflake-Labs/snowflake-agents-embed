import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./oauth-external.js', async (orig) => ({
  ...(await orig<typeof import('./oauth-external.js')>()),
  exchangeExternalToken: vi.fn(async () => ({ access_token: 'ext-at', refresh_token: 'ext-rt', expires_in: 600 })),
  validateExternalToken: vi.fn(async () => ({ upn: 'someone@example.com' })),
}))

import { getSession, handleKeyFor, resetOAuthBroker } from './oauth-broker.js'
import { registerOAuthRoutes } from './oauth-routes.js'
import type { OAuthRoutesConfig } from './oauth-routes.js'

const config: OAuthRoutesConfig = {
  snowflakeAccount: 'acct',
  externalOauth: {
    clientId: 'c',
    redirectUri: 'https://edge.example/oauth/callback',
    audience: ['api://sf'],
    scope: 'openid',
    issuers: ['https://login.microsoftonline.com/t/v2.0'],
    authorizeUrl: 'https://login.microsoftonline.com/t/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/t/oauth2/v2.0/token',
    jwksUrl: 'https://login.microsoftonline.com/t/discovery/v2.0/keys',
  },
}
const SECRET = 'b'.repeat(40)
const HANDLE = handleKeyFor(SECRET)

function build(bindHostUser?: boolean): Hono {
  const app = new Hono()
  registerOAuthRoutes(app, config, { userField: 'hostUser', userLabel: 'Host user', bindHostUser })
  return app
}

async function flow(app: Hono, body: Record<string, unknown>) {
  const init = await app.request('/oauth/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handle: HANDLE, ...body }),
  })
  if (init.status !== 200) return { init }
  const ticket = ((await init.json()) as { ticket: string }).ticket
  const start = await app.request(`/oauth/start?ticket=${ticket}`, { redirect: 'manual' })
  const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0]
  const cb = await app.request(`/oauth/callback?code=c&state=${ticket}`, { headers: { Cookie: cookie } })
  return { init, cb }
}

describe('external oauth host-user binding', () => {
  beforeEach(() => resetOAuthBroker())

  it('binds by default: init requires the user and a mismatched upn is refused', async () => {
    expect((await flow(build(), {})).init.status).toBe(400)
    const { cb } = await flow(build(), { hostUser: 'other@example.com' })
    expect(cb?.status).toBe(403)
    expect(getSession(HANDLE)).toBeUndefined()
  })

  it('bindHostUser:false makes the user optional and skips the upn match', async () => {
    const app = build(false)
    const { cb } = await flow(app, {})
    expect(cb?.status).toBe(200)
    // Staged until the opener redeems the completion code with the sid.
    expect(getSession(HANDLE)).toBeUndefined()
    const code = /data-code="([A-Za-z0-9_-]+)"/.exec(await cb!.text())![1]
    const poll = await app.request('/oauth/poll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sid: SECRET, code }),
    })
    expect(poll.status).toBe(200)
    expect(getSession(HANDLE)?.accessToken).toBe('ext-at')
  })
})
