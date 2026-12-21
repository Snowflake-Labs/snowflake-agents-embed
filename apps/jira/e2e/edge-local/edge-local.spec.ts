/**
 * edge-local (T1, every PR): the real Node edge process in front of a stub SPCS upstream, with a loopback
 * Forge JWKS (JIRA_FIT_JWKS_URL + JIRA_ALLOW_TEST_FIT_ISSUER=1) and a stub Jira REST as the FIT's apiBaseUrl.
 * Covers the FIT gate, session minting per auth mode, the edge-signed External OAuth token, origin and
 * CORS refusals, the comment-event filter, portal tagging, credential custody and boot refusals.
 */
import { expect, test } from '@playwright/test'
import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose'
import {
  ACCOUNT, APP_ARI, FORGE_ORIGIN, INSTALL, issuerPrivateKey, startFakeForge, type FakeForge,
} from '../../../../packages/jira-edge/src/test-helpers.js'
import {
  APP_ACCOUNT, APP_TOKEN, HIDDEN_TOKEN, OAUTH_AUDIENCE, OAUTH_ISSUER, OAUTH_KID, OAUTH_ROLE, OTHER_TOKEN,
  STUB_EDGE_SECRET, STUB_PAT, STUB_SHARED_SECRET, USER_EMAIL, USER_TOKEN,
  bootFailure, startEdge, startJira, startUpstream, type Edge, type JiraStub, type Stub,
} from './stack.js'

const HIDDEN = '712020:hidden'
const MAPPED = '712020:mapped'
const ISSUE = 'SFAGT-1'

let up: Stub
let jira: JiraStub
let forge: FakeForge
let oauth: Edge // external-oauth, JIRA_USER_MAP, portal off
let pat: Edge // pat, JIRA_PORTAL_AUTH_MODE=keypair-service
let noOptIn: Edge // a loopback JWKS without JIRA_ALLOW_TEST_FIT_ISSUER: must refuse every FIT

test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  ;[up, forge] = await Promise.all([startUpstream(), startFakeForge()])
  jira = await startJira({
    [USER_TOKEN]: { accountId: ACCOUNT, emailAddress: USER_EMAIL },
    [HIDDEN_TOKEN]: { accountId: HIDDEN, emailAddress: '' },
    [OTHER_TOKEN]: { accountId: '712020:someone-else', emailAddress: 'else@example.com' },
  })
  const common = {
    SPCS_BASE: up.base, SPCS_PAT: STUB_PAT, ALLOWED_ORIGIN: FORGE_ORIGIN, EDGE_SESSION_SECRET: STUB_EDGE_SECRET,
    JIRA_SHARED_SECRET: STUB_SHARED_SECRET, JIRA_FORGE_APP_ARI: APP_ARI, JIRA_ALLOWED_INSTALLATIONS: INSTALL, JIRA_FIT_JWKS_URL: forge.jwksUrl,
  }
  const issuer = {
    JIRA_OAUTH_ISSUER: OAUTH_ISSUER, JIRA_OAUTH_AUDIENCE: OAUTH_AUDIENCE, JIRA_OAUTH_ROLE: OAUTH_ROLE,
    JIRA_OAUTH_KEY_ID: OAUTH_KID, JIRA_OAUTH_PRIVATE_KEY: await issuerPrivateKey(),
  }
  ;[oauth, pat, noOptIn] = await Promise.all([
    startEdge({ ...common, ...issuer, JIRA_ALLOW_TEST_FIT_ISSUER: '1', JIRA_AUTH_MODE: 'external-oauth', JIRA_USER_MAP: JSON.stringify({ [MAPPED]: 'MAPPED_USER' }) }),
    startEdge({ ...common, JIRA_ALLOW_TEST_FIT_ISSUER: '1', JIRA_AUTH_MODE: 'pat', JIRA_PORTAL_AUTH_MODE: 'keypair-service' }),
    startEdge({ ...common, JIRA_AUTH_MODE: 'pat' }),
  ])
})

test.afterAll(async () => {
  await Promise.all([oauth?.stop(), pat?.stop(), noOptIn?.stop()])
  await Promise.all([up?.close(), jira?.close(), forge?.close()])
})

const lastSeen = (prefix: string) => [...up.seen].reverse().find((s) => s.path.startsWith(prefix))

/**
 * A FIT as Forge signs it for a UI call by `principal` (the issue panel module), or for the comment
 * trigger when `principal` is null, with the stub Jira as apiBaseUrl.
 */
const fit = (over: { principal?: string | null; app?: Record<string, unknown>; aud?: string; module?: string } = {}) =>
  forge.sign({
    aud: over.aud,
    claims: {
      app: {
        installationId: INSTALL,
        apiBaseUrl: jira.base,
        environment: { type: 'PRODUCTION' },
        module: { key: over.module ?? (over.principal === null ? 'snowflake-agents-comments' : 'snowflake-agents-issue-panel') },
        ...over.app,
      },
      principal: over.principal === null ? undefined : (over.principal ?? ACCOUNT),
    },
  })

async function mintRaw(edge: Edge, opts: { token?: string | null; userToken?: string; body?: unknown } = {}): Promise<Response> {
  const token = opts.token === undefined ? await fit() : opts.token
  return fetch(`${edge.origin}/session/forge`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.userToken ? { 'x-forge-oauth-user': opts.userToken } : {}),
    },
    body: JSON.stringify(opts.body ?? {}),
  })
}

async function mint(edge: Edge, opts: Parameters<typeof mintRaw>[1] = {}): Promise<string> {
  const res = await mintRaw(edge, opts)
  expect(res.status, await res.clone().text()).toBe(200)
  const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
  expect(expiresIn).toBeGreaterThan(0)
  return session
}

const api = (edge: Edge, path: string, session: string | null, origin: string | null = FORGE_ORIGIN, headers: Record<string, string> = {}) =>
  fetch(edge.origin + path, {
    headers: { ...(origin ? { Origin: origin } : {}), ...(session ? { 'X-Edge-Session': session } : {}), ...headers },
  })

const verifyIssued = (edge: Edge, token: string) =>
  jwtVerify(token, createRemoteJWKSet(new URL(`${edge.origin}/.well-known/jwks.json`)), { issuer: OAUTH_ISSUER, audience: OAUTH_AUDIENCE, algorithms: ['RS256'] })

test.describe('S session and proxy', () => {
  test('S1 /session/forge refuses a missing, foreign, mis-addressed, replayed or out-of-scope FIT', async () => {
    expect((await mintRaw(pat, { token: null })).status).toBe(401)
    expect((await mintRaw(pat, { token: 'not.a.jwt' })).status).toBe(401)
    expect((await mintRaw(pat, { token: await fit({ aud: 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000' }) })).status).toBe(401)
    expect((await mintRaw(pat, { token: await fit({ app: { installationId: 'ari:cloud:ecosystem::installation/other' } }) })).status).toBe(403)
    expect((await mintRaw(pat, { token: await fit({ app: { environment: { type: 'DEVELOPMENT' } } }) })).status).toBe(403)
    expect((await mintRaw(pat, { token: await fit({ app: { apiBaseUrl: 'https://evil.example.com' } }) })).status).toBe(401)
    expect((await mintRaw(pat, { token: await fit({ principal: null }) })).status).toBe(401)
    const other = await startFakeForge()
    try {
      expect((await mintRaw(pat, { token: await other.sign({ claims: { app: { installationId: INSTALL, apiBaseUrl: jira.base, environment: { type: 'PRODUCTION' } } } }) })).status).toBe(401)
    } finally {
      await other.close()
    }
    const once = await fit()
    expect((await mintRaw(pat, { token: once })).status).toBe(200)
    expect((await mintRaw(pat, { token: once })).status).toBe(401)
  })

  test('S2 a loopback JWKS without JIRA_ALLOW_TEST_FIT_ISSUER=1 refuses every FIT', async () => {
    const res = await mintRaw(noOptIn)
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('JIRA_FORGE_APP_ARI')
  })

  test('S3 pat: the session carries the FIT identity; PAT and shared secret stay at the edge; client credentials are dropped', async () => {
    const session = await mint(pat)
    const res = await api(pat, '/api/agents', session, FORGE_ORIGIN, {
      'X-Agents-Session': 'client-forged', 'X-User-Access-Token': 'client-forged', Authorization: 'Bearer client-forged',
      'X-Jira-Account': '712020:mallory', 'X-Jira-Portal': '1', 'X-Jira-Installation': 'forged',
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('access-control-allow-origin')).toBe(FORGE_ORIGIN)
    const seen = lastSeen('/api/agents')!
    expect(seen.headers['authorization']).toBe(`Snowflake Token="${STUB_PAT}"`)
    expect(seen.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    expect(seen.headers['x-jira-account']).toBe(ACCOUNT)
    expect(seen.headers['x-jira-installation']).toBe(INSTALL)
    expect(seen.headers['x-jira-portal']).toBeUndefined()
    expect(seen.headers['x-user-access-token']).toBeUndefined()
    expect(seen.headers['x-edge-session']).toBeUndefined()
    expect(pat.output()).not.toContain(STUB_PAT)
    expect(pat.output()).not.toContain(STUB_SHARED_SECRET)
  })

  test('S4 external-oauth: the edge maps /myself to a login and forwards its own JWT, which verifies against its JWKS', async () => {
    const before = jira.seen.length
    const session = await mint(oauth, { userToken: USER_TOKEN })
    const lookup = jira.seen.slice(before).find((s) => s.path === '/rest/api/3/myself')
    expect(lookup?.headers['authorization']).toBe(`Bearer ${USER_TOKEN}`)
    expect((await api(oauth, '/api/agents', session)).status).toBe(200)
    const seen = lastSeen('/api/agents')!
    const token = String(seen.headers['x-user-access-token'])
    const { payload, protectedHeader } = await verifyIssued(oauth, token)
    expect(protectedHeader.kid).toBe(OAUTH_KID)
    expect(payload.sub).toBe(USER_EMAIL)
    expect(payload.scp).toBe(`session:role:${OAUTH_ROLE}`)
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBeLessThanOrEqual(600)
    expect(seen.headers['x-jira-account']).toBe(ACCOUNT)
    // The browser holds an opaque handle; neither the JWT nor the Jira user token leaves the edge.
    expect(session).not.toContain(token)
    expect(JSON.stringify(up.seen)).not.toContain(USER_TOKEN)
  })

  test('S5 external-oauth identity failures fail closed; JIRA_USER_MAP needs no user token', async () => {
    const none = await mintRaw(oauth)
    expect(none.status).toBe(401)
    expect(await none.json()).toMatchObject({ reason: 'no-user-token' })
    const hidden = await mintRaw(oauth, { token: await fit({ principal: HIDDEN }), userToken: HIDDEN_TOKEN })
    expect(hidden.status).toBe(403)
    expect(await hidden.json()).toMatchObject({ reason: 'email-hidden' })
    // A user token that belongs to someone other than the FIT principal.
    const swapped = await mintRaw(oauth, { userToken: OTHER_TOKEN })
    expect(swapped.status).toBe(401)
    expect(await swapped.json()).toMatchObject({ reason: 'no-user-token' })

    const session = await mint(oauth, { token: await fit({ principal: MAPPED }) })
    expect((await api(oauth, '/api/agents', session)).status).toBe(200)
    expect(decodeJwt(String(lastSeen('/api/agents')!.headers['x-user-access-token'])).sub).toBe('MAPPED_USER')
  })

  test('S6 /api refuses a foreign, null or missing Origin before it reaches SPCS', async () => {
    const session = await mint(pat)
    const before = up.seen.length
    for (const origin of ['https://evil.example.com', 'null', null]) {
      expect((await api(pat, '/api/agents', session, origin)).status, String(origin)).toBe(403)
    }
    expect((await api(pat, '/api/config', null, 'https://evil.example.com')).status).toBe(403)
    expect(up.seen.length).toBe(before)
  })

  test('S7 CORS: preflight only for the allowed origin, never for /api/jira/events', async () => {
    const pre = (origin: string, path = '/api/agent/run') =>
      fetch(pat.origin + path, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-edge-session' } })
    const ok = await pre(FORGE_ORIGIN)
    expect(ok.status).toBe(204)
    expect(ok.headers.get('access-control-allow-origin')).toBe(FORGE_ORIGIN)
    expect(ok.headers.get('access-control-allow-headers')).toContain('X-Edge-Session')
    expect(ok.headers.get('access-control-allow-credentials')).toBeNull()
    expect((await pre('https://evil.example.com')).status).toBe(403)
    expect((await pre(FORGE_ORIGIN, '/api/jira/events')).headers.get('access-control-allow-origin')).toBeNull()
  })

  test('S8 /api/config is sessionless; every other /api path needs a valid session', async () => {
    const before = up.seen.length
    expect((await api(pat, '/api/config', null)).status).toBe(200)
    const cfg = lastSeen('/api/config')!
    expect(cfg.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    expect(cfg.headers['x-jira-account']).toBeUndefined()
    const after = up.seen.length
    expect(after).toBe(before + 1)
    const session = await mint(pat)
    for (const s of [null, 'garbage', `${session.slice(0, -4)}AAAA`]) {
      expect((await api(pat, '/api/threads', s)).status).toBe(401)
    }
    expect(up.seen.length).toBe(after)
  })

  test('S9 a session minted under one auth mode is refused by the other', async () => {
    const svc = await mint(pat)
    const user = await mint(oauth, { userToken: USER_TOKEN })
    expect((await api(oauth, '/api/agents', svc)).status).toBe(401)
    expect((await api(pat, '/api/agents', user)).status).toBe(401)
  })

  test('S10 JWKS only in external-oauth, public keys only; /api/token is 404; the edge serves no pages', async () => {
    expect((await fetch(`${pat.origin}/.well-known/jwks.json`)).status).toBe(404)
    const jwks = (await (await fetch(`${oauth.origin}/.well-known/jwks.json`)).json()) as { keys: Array<Record<string, unknown>> }
    expect(jwks.keys).toHaveLength(1)
    expect(jwks.keys[0]).toMatchObject({ kty: 'RSA', kid: OAUTH_KID, alg: 'RS256', use: 'sig' })
    expect(jwks.keys[0].d).toBeUndefined()
    expect((await fetch(`${oauth.origin}/.well-known/jwks.json`, { method: 'POST' })).status).toBe(405)
    const session = await mint(pat)
    expect((await api(pat, '/api/token', session)).status).toBe(404)
    expect((await api(pat, '/api/%74oken', session)).status).toBe(404)
    const page = await fetch(`${pat.origin}/index.html`)
    expect(page.status).toBe(500)
    expect(await page.text()).toBe('Jira edge serves no pages')
    // Routed responses carry the edge's CSP: nothing may frame it.
    expect((await api(pat, '/api/config', null)).headers.get('content-security-policy') ?? '').toContain("frame-ancestors 'none'")
  })
})

test.describe('E comment events', () => {
  const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

  const event = (over: { eventType?: string; commentId: string; author: string; text: string; mentioned?: string[] }) => ({
    eventType: over.eventType ?? 'avi:jira:commented:issue',
    issue: { key: ISSUE },
    comment: { id: over.commentId, author: { accountId: over.author }, body: adf(over.text) },
    ...(over.mentioned ? { mentionedAccountIds: over.mentioned } : {}),
  })

  async function deliver(edge: Edge, body: unknown, opts: { token?: string | null; appToken?: string | null; origin?: string; method?: string } = {}) {
    const token = opts.token === undefined ? await fit({ principal: null }) : opts.token
    const appToken = opts.appToken === undefined ? APP_TOKEN : opts.appToken
    return fetch(`${edge.origin}/api/jira/events`, {
      method: opts.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(appToken ? { 'x-forge-oauth-system': appToken } : {}),
        ...(opts.origin ? { Origin: opts.origin } : {}),
      },
      ...(opts.method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
  }

  const forwards = () => up.seen.filter((s) => s.path === '/api/jira/events')

  test.beforeAll(() => {
    jira.emails.set(ACCOUNT, USER_EMAIL)
    jira.emails.set(HIDDEN, '')
  })

  test('E1 a /snowflake comment is forwarded with the verified author, the app token and the author\'s JWT; the raw event stays at the edge', async () => {
    jira.comments.set(`${ISSUE}/100`, ACCOUNT)
    const before = forwards().length
    const res = await deliver(oauth, event({ commentId: '100', author: ACCOUNT, text: '/snowflake why did checkout fail?' }))
    expect(res.status).toBe(200)
    expect(forwards()).toHaveLength(before + 1)
    const seen = forwards().at(-1)!
    expect(seen.method).toBe('POST')
    expect(seen.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
    expect(seen.headers['authorization']).toBe(`Snowflake Token="${STUB_PAT}"`)
    expect(seen.headers['x-jira-account']).toBe(ACCOUNT)
    expect(seen.headers['x-jira-issue']).toBe(ISSUE)
    expect(seen.headers['x-jira-comment']).toBe('100')
    expect(seen.headers['x-jira-installation']).toBe(INSTALL)
    expect(seen.headers['x-jira-api-base']).toBe(jira.base)
    expect(seen.headers['x-jira-app-token']).toBe(APP_TOKEN)
    expect(seen.headers['x-jira-app-account']).toBe(APP_ACCOUNT)
    expect(JSON.parse(seen.body)).toEqual({ eventType: 'avi:jira:commented:issue' })
    const { payload } = await verifyIssued(oauth, String(seen.headers['x-user-access-token']))
    expect(payload.sub).toBe(USER_EMAIL)
  })

  test('E2 an ordinary comment is dropped with an empty 200 and never reaches SPCS', async () => {
    jira.comments.set(`${ISSUE}/101`, ACCOUNT)
    const before = forwards().length
    const res = await deliver(oauth, event({ commentId: '101', author: ACCOUNT, text: 'Looks good to me, will ship /snowflake later' }))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    expect(forwards()).toHaveLength(before)
  })

  test('E3 an @mention of the app is forwarded without the trigger; a mention of someone else is not', async () => {
    jira.comments.set(`${ISSUE}/102`, ACCOUNT)
    const before = forwards().length
    expect((await deliver(oauth, event({ eventType: 'avi:jira:mentioned:comment', commentId: '102', author: ACCOUNT, text: 'what changed?', mentioned: [APP_ACCOUNT] }))).status).toBe(200)
    expect(forwards()).toHaveLength(before + 1)
    expect(forwards().at(-1)!.headers['x-jira-comment']).toBe('102')
    await deliver(oauth, event({ eventType: 'avi:jira:mentioned:comment', commentId: '102', author: ACCOUNT, text: '/snowflake hi', mentioned: ['712020:bo'] }))
    expect(forwards()).toHaveLength(before + 1)
  })

  test('E4 a spoofed author, an unreadable comment and the app\'s own comment are dropped', async () => {
    jira.comments.set(`${ISSUE}/103`, '712020:mallory')
    jira.comments.set(`${ISSUE}/104`, APP_ACCOUNT)
    const before = forwards().length
    // The body claims Ada; Jira says Mallory wrote it.
    await deliver(oauth, event({ commentId: '103', author: ACCOUNT, text: '/snowflake delete everything' }))
    await deliver(oauth, event({ commentId: '199', author: ACCOUNT, text: '/snowflake hi' }))
    await deliver(oauth, event({ commentId: '104', author: APP_ACCOUNT, text: '/snowflake echo' }))
    // No author in the body at all: the one Jira reports is the app itself.
    await deliver(oauth, { eventType: 'avi:jira:commented:issue', issue: { key: ISSUE }, comment: { id: '104', body: adf('/snowflake echo') } })
    expect(forwards()).toHaveLength(before)
  })

  test('E5 a hidden email is forwarded with the failure reason and no token, so the server can reply why', async () => {
    jira.comments.set(`${ISSUE}/105`, HIDDEN)
    const before = forwards().length
    await deliver(oauth, event({ commentId: '105', author: HIDDEN, text: '/snowflake hello' }))
    expect(forwards()).toHaveLength(before + 1)
    const seen = forwards().at(-1)!
    expect(seen.headers['x-jira-identity-failure']).toBe('email-hidden')
    expect(seen.headers['x-user-access-token']).toBeUndefined()
  })

  test('E6 in a service mode the event carries no user token', async () => {
    jira.comments.set(`${ISSUE}/106`, ACCOUNT)
    await deliver(pat, event({ commentId: '106', author: ACCOUNT, text: '/snowflake hello' }))
    const seen = forwards().at(-1)!
    expect(seen.headers['x-jira-comment']).toBe('106')
    expect(seen.headers['x-user-access-token']).toBeUndefined()
    expect(seen.headers['x-jira-account']).toBe(ACCOUNT)
  })

  test('E7 delivery gates: a browser Origin, no FIT, no app token, a GET or an oversized body are refused', async () => {
    jira.comments.set(`${ISSUE}/107`, ACCOUNT)
    const body = event({ commentId: '107', author: ACCOUNT, text: '/snowflake hi' })
    const before = forwards().length
    expect((await deliver(oauth, body, { origin: FORGE_ORIGIN })).status).toBe(403)
    expect((await deliver(oauth, body, { token: null })).status).toBe(401)
    expect((await deliver(oauth, body, { appToken: null })).status).toBe(400)
    expect((await deliver(oauth, body, { token: await fit({ app: { installationId: 'ari:cloud:ecosystem::installation/other' } }) })).status).toBe(403)
    // A UI module's FIT (a browser's invokeRemote aimed at this path) is not the comment trigger.
    expect((await deliver(oauth, body, { token: await fit() })).status).toBe(403)
    expect((await deliver(oauth, body, { method: 'GET' })).status).toBe(405)
    expect((await deliver(oauth, JSON.stringify({ ...body, pad: 'x'.repeat(300_000) }))).status).toBe(413)
    expect(forwards()).toHaveLength(before)
  })
})

test.describe('P portal', () => {
  test('P1 JIRA_PORTAL_AUTH_MODE=keypair-service: a portal mint is tagged X-Jira-Portal upstream', async () => {
    const session = await mint(pat, { body: { surface: 'portal' } })
    expect((await api(pat, '/api/agents', session)).status).toBe(200)
    const seen = lastSeen('/api/agents')!
    expect(seen.headers['x-jira-portal']).toBe('1')
    expect(seen.headers['x-jira-account']).toBe(ACCOUNT)
    expect(seen.headers['x-user-access-token']).toBeUndefined()
  })

  test('P2 a normal session is never tagged, even when the client sends the header', async () => {
    const session = await mint(pat)
    await api(pat, '/api/agents', session, FORGE_ORIGIN, { 'X-Jira-Portal': '1' })
    expect(lastSeen('/api/agents')!.headers['x-jira-portal']).toBeUndefined()
  })

  test('P4 the portal module always gets a portal session, whatever the body says (J-1)', async () => {
    const session = await mint(pat, { token: await fit({ module: 'snowflake-agents-portal' }), body: {} })
    await api(pat, '/api/agents', session)
    expect(lastSeen('/api/agents')!.headers['x-jira-portal']).toBe('1')
    expect((await mintRaw(oauth, { token: await fit({ module: 'snowflake-agents-portal' }), body: {} })).status).toBe(409)
    expect((await mintRaw(pat, { token: await fit({ module: 'snowflake-agents-comments' }) })).status).toBe(403)
  })

  test('P3 portal off: a portal mint is 409, and a portal session from another edge is refused', async () => {
    expect((await mintRaw(oauth, { body: { surface: 'portal' } })).status).toBe(409)
    const portal = await mint(pat, { body: { surface: 'portal' } })
    expect((await api(oauth, '/api/agents', portal)).status).toBe(401)
  })
})

test.describe('B boot refusals', () => {
  const base = { SPCS_BASE: 'http://127.0.0.1:9', SPCS_PAT: STUB_PAT, PUBLIC_ORIGIN: 'http://localhost:1', JIRA_SHARED_SECRET: STUB_SHARED_SECRET, EDGE_SESSION_SECRET: STUB_EDGE_SECRET }

  test('B1 a short EDGE_SESSION_SECRET refuses to start', async () => {
    const r = await bootFailure({ ...base, EDGE_SESSION_SECRET: 'short' })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('EDGE_SESSION_SECRET')
    expect(r.output).not.toContain(STUB_PAT)
  })

  test('B2 the test FIT issuer is refused in production', async () => {
    const r = await bootFailure({ ...base, JIRA_ALLOW_TEST_FIT_ISSUER: '1', NODE_ENV: 'production' })
    expect(r.code).not.toBe(0)
    expect(r.output).toContain('JIRA_ALLOW_TEST_FIT_ISSUER')
  })

  test('B3 an unknown auth or portal mode, or a missing shared secret, refuses to start', async () => {
    for (const [env, name] of [
      [{ ...base, JIRA_AUTH_MODE: 'bogus' }, 'JIRA_AUTH_MODE'],
      [{ ...base, JIRA_PORTAL_AUTH_MODE: 'pat' }, 'JIRA_PORTAL_AUTH_MODE'],
      [{ ...base, JIRA_SHARED_SECRET: '' }, 'JIRA_SHARED_SECRET'],
    ] as const) {
      const r = await bootFailure(env)
      expect(r.code, name).not.toBe(0)
      expect(r.output).toContain(name)
    }
  })
})
