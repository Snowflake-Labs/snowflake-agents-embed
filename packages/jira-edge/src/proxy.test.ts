// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import type { JiraEdgeEnv } from './env'
import { resetFitCachesForTest } from './forge-fit'
import { resetIssuerForTest } from './issuer'
import { resetEventCachesForTest } from './events'
import { EVENTS_PATH, route } from './proxy'
import { openJiraSession } from './session'
import {
  ACCOUNT, API_BASE, APP_ARI, FORGE_ORIGIN, INSTALL, issuerPrivateKey, PORTAL_MODULE_KEY, startFakeForge, TRIGGER_MODULE_KEY, type FakeForge,
} from './test-helpers'

const SECRET = 's'.repeat(48)
const SHARED = 'shared-secret-value-shared-secret'
const SNOWFLAKE = 'https://acct.snowflakecomputing.com'
let forge: FakeForge
let oauthEnv: JiraEdgeEnv
let patEnv: JiraEdgeEnv
let fetchMock: ReturnType<typeof vi.fn>
let myself: () => Response
let commentAuthor: string
let commentAuthorType: string | undefined
let appMyself: () => Response
let botUser: () => Response
const APP_ACCOUNT = '557058:app'

beforeAll(async () => {
  forge = await startFakeForge()
  const base: JiraEdgeEnv = {
    SPCS_BASE: 'https://spcs.example',
    SPCS_PAT: 'service-pat',
    ALLOWED_ORIGIN: FORGE_ORIGIN,
    EDGE_SESSION_SECRET: SECRET,
    JIRA_SHARED_SECRET: SHARED,
    JIRA_FORGE_APP_ARI: APP_ARI,
    JIRA_ALLOWED_INSTALLATIONS: INSTALL,
    JIRA_FIT_JWKS_URL: forge.jwksUrl,
    JIRA_ALLOW_TEST_FIT_ISSUER: '1',
  }
  oauthEnv = {
    ...base,
    JIRA_OAUTH_ISSUER: 'https://edge.example',
    JIRA_OAUTH_AUDIENCE: SNOWFLAKE,
    JIRA_OAUTH_ROLE: 'JIRA_USER_ROLE',
    JIRA_OAUTH_KEY_ID: 'k1',
    JIRA_OAUTH_PRIVATE_KEY: await issuerPrivateKey(),
  }
  patEnv = { ...base, JIRA_AUTH_MODE: 'pat' }
})
afterAll(() => forge.close())

beforeEach(() => {
  resetFitCachesForTest()
  resetIssuerForTest()
  myself = () => Response.json({ accountId: ACCOUNT, emailAddress: 'ada@example.com' })
  commentAuthor = ACCOUNT
  commentAuthorType = 'atlassian'
  appMyself = () => Response.json({ accountId: APP_ACCOUNT, accountType: 'app' })
  botUser = () => Response.json({ accountId: ACCOUNT, emailAddress: 'ada@example.com' })
  resetEventCachesForTest()
  fetchMock = vi.fn(async (input: string | Request, init?: RequestInit) => {
    const url = urlOf(input)
    const auth = new Headers(init?.headers).get('Authorization')
    if (url === `${API_BASE}/rest/api/3/myself`) return auth === 'Bearer app-system-token' ? appMyself() : myself()
    if (url === `${API_BASE}/rest/api/3/issue/SAM1-7/comment/10001`) return Response.json({ author: { accountId: commentAuthor, accountType: commentAuthorType } })
    if (url.startsWith(`${API_BASE}/rest/api/3/user?accountId=`)) return botUser()
    return Response.json({ ok: true })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const call = (path: string, env: JiraEdgeEnv, init: RequestInit = {}) =>
  route(new Request(`https://edge.example${path}`, init), env, defaultRuntime) as Promise<Response>

async function mint(env: JiraEdgeEnv, headers: Record<string, string> = {}, fit?: string): Promise<Response> {
  return call('/session/forge', env, {
    method: 'POST',
    headers: { Authorization: `Bearer ${fit ?? (await forge.sign())}`, 'x-forge-oauth-user': 'jira-user-token', ...headers },
  })
}

async function sessionFor(env: JiraEdgeEnv): Promise<string> {
  const res = await mint(env)
  expect(res.status).toBe(200)
  return ((await res.json()) as { session: string }).session
}

// The Jira lookup passes a URL string; the SPCS forward passes a Request.
const urlOf = (input: string | Request) => (typeof input === 'string' ? input : input.url)
const upstreamCalls = () => fetchMock.mock.calls.filter(([u]) => urlOf(u).startsWith('https://spcs.example'))
const lastUpstream = async () => {
  const req = upstreamCalls().at(-1)![0] as Request
  return { url: req.url, headers: req.headers, body: await req.text() }
}

describe('POST /session/forge (external-oauth)', () => {
  it('maps the user by email and seals an External OAuth JWT Snowflake can verify from the JWKS', async () => {
    const res = await mint(oauthEnv)
    expect(res.status).toBe(200)
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBeLessThanOrEqual(600)
    const opened = await openJiraSession(session, SECRET)
    expect(opened).toMatchObject({ m: 'user', a: ACCOUNT, i: INSTALL })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_BASE}/rest/api/3/myself`)
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer jira-user-token')

    const jwks = await (await call('/.well-known/jwks.json', oauthEnv)).json()
    const { payload } = await jwtVerify(opened!.tok!, createLocalJWKSet(jwks as never), { issuer: 'https://edge.example', audience: SNOWFLAKE })
    expect(payload).toMatchObject({ sub: 'ada@example.com', scp: 'session:role:JIRA_USER_ROLE' })
  })

  it('uses JIRA_USER_MAP before any lookup', async () => {
    const env = { ...oauthEnv, JIRA_USER_MAP: JSON.stringify({ [ACCOUNT]: 'ADA_SVC' }) }
    const res = await mint(env, { 'x-forge-oauth-user': '' })
    expect(res.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each<[string, () => Response, number, string | undefined]>([
    ['a hidden email', () => Response.json({ accountId: ACCOUNT }), 403, 'email-hidden'],
    ['a token for another account', () => Response.json({ accountId: 'other', emailAddress: 'eve@example.com' }), 401, 'no-user-token'],
    ['a rejected token', () => new Response(null, { status: 401 }), 401, 'no-user-token'],
    ['Jira down', () => new Response(null, { status: 503 }), 503, 'unavailable'],
  ])('fails closed on %s', async (_name, reply, status, reason) => {
    myself = reply
    const res = await mint(oauthEnv)
    expect(res.status).toBe(status)
    expect(((await res.json()) as { reason?: string }).reason).toBe(reason)
  })

  it('refuses a missing user token, a FIT without a user, a bad or replayed FIT and GET', async () => {
    expect((await mint(oauthEnv, { 'x-forge-oauth-user': '' })).status).toBe(401)
    expect((await mint(oauthEnv, {}, await forge.sign({ claims: { principal: undefined } }))).status).toBe(401)
    expect((await mint(oauthEnv, {}, await forge.sign({ aud: 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000' }))).status).toBe(401)
    const fit = await forge.sign()
    expect((await mint(oauthEnv, {}, fit)).status).toBe(200)
    expect((await mint(oauthEnv, {}, fit)).status).toBe(401)
    expect((await call('/session/forge', oauthEnv)).status).toBe(405)
  })

  it('answers 500 for a malformed user map or missing issuer settings', async () => {
    expect((await mint({ ...oauthEnv, JIRA_USER_MAP: '[1]' })).status).toBe(500)
    const res = await mint({ ...oauthEnv, JIRA_OAUTH_PRIVATE_KEY: '' })
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('JIRA_OAUTH_PRIVATE_KEY')
  })
})

describe('POST /session/forge (service modes)', () => {
  it('seals only the verified account and installation, without a Jira lookup', async () => {
    const opened = await openJiraSession(await sessionFor(patEnv), SECRET)
    expect(opened).toEqual({ m: 'svc', a: ACCOUNT, i: INSTALL })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('/api from the SPA', () => {
  const spa = (path: string, env: JiraEdgeEnv, session: string | null, extra: Record<string, string> = {}) =>
    call(path, env, { headers: { Origin: FORGE_ORIGIN, ...(session ? { 'X-Edge-Session': session } : {}), ...extra } })

  it('forwards a user session as X-User-Access-Token with the Jira identity and CORS', async () => {
    const session = await sessionFor(oauthEnv)
    const tok = (await openJiraSession(session, SECRET))!.tok
    const res = await spa('/api/agents', oauthEnv, session, { 'X-Jira-Account': 'spoofed', 'X-User-Access-Token': 'spoofed' })
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(FORGE_ORIGIN)
    const up = await lastUpstream()
    expect(up.url).toBe('https://spcs.example/api/agents')
    expect(up.headers.get('X-User-Access-Token')).toBe(tok)
    expect(up.headers.get('X-Agents-Session')).toBe(SHARED)
    expect(up.headers.get('X-Jira-Account')).toBe(ACCOUNT)
    expect(up.headers.get('Authorization')).toBe('Snowflake Token="service-pat"')
  })

  it('reads /api/config without a session but nothing else', async () => {
    expect((await spa('/api/config', patEnv, null)).status).toBe(200)
    expect((await lastUpstream()).headers.get('X-Jira-Account')).toBeNull()
    expect((await spa('/api/agents', patEnv, null)).status).toBe(401)
    expect((await spa('/api/agents', patEnv, 'not-a-session')).status).toBe(401)
  })

  it('refuses a session minted under another auth mode', async () => {
    expect((await spa('/api/agents', oauthEnv, await sessionFor(patEnv))).status).toBe(401)
  })

  it('refuses a missing, null or unlisted Origin', async () => {
    const session = await sessionFor(patEnv)
    for (const origin of [undefined, 'null', 'https://evil.example']) {
      const headers: Record<string, string> = { 'X-Edge-Session': session, ...(origin ? { Origin: origin } : {}) }
      expect((await call('/api/agents', patEnv, { headers })).status).toBe(403)
    }
    expect(upstreamCalls()).toHaveLength(0)
  })

  it('answers CORS preflight only for an allowed origin', async () => {
    const ok = await call('/api/agents', patEnv, { method: 'OPTIONS', headers: { Origin: FORGE_ORIGIN } })
    expect(ok.status).toBe(204)
    expect(ok.headers.get('Access-Control-Allow-Headers')).toContain('X-Edge-Session')
    expect((await call('/api/agents', patEnv, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })).status).toBe(403)
  })

  it('answers 500 without JIRA_SHARED_SECRET or with an unknown auth mode', async () => {
    expect((await spa('/api/config', { ...patEnv, JIRA_SHARED_SECRET: '' }, null)).status).toBe(500)
    expect((await spa('/api/config', { ...patEnv, JIRA_AUTH_MODE: 'nope' }, null)).status).toBe(500)
  })
})

describe('POST /api/jira/events', () => {
  const commented = (text: string, author = ACCOUNT) => ({
    eventType: 'avi:jira:commented:issue',
    issue: { key: 'SAM1-7' },
    comment: { id: '10001', author: { accountId: author }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } },
  })
  const deliver = async (
    init: { env?: JiraEdgeEnv; body?: unknown; fit?: string | null; origin?: string; systemToken?: string | null; method?: string } = {},
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const fit = init.fit === undefined ? await forge.sign({ claims: { principal: undefined }, module: TRIGGER_MODULE_KEY }) : init.fit
    if (fit) headers.Authorization = `Bearer ${fit}`
    if (init.systemToken !== null) headers['x-forge-oauth-system'] = init.systemToken ?? 'app-system-token'
    if (init.origin) headers.Origin = init.origin
    const method = init.method ?? 'POST'
    const body = JSON.stringify(init.body ?? commented('/snowflake how did west do?'))
    return call(EVENTS_PATH, init.env ?? oauthEnv, { method, headers, ...(method === 'POST' ? { body } : {}) })
  }

  it('forwards a triggered comment with the verified author, the app token and their External OAuth JWT', async () => {
    const res = await deliver()
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    const up = await lastUpstream()
    expect(up.url).toBe(`https://spcs.example${EVENTS_PATH}`)
    expect(JSON.parse(up.body)).toMatchObject({ eventType: 'avi:jira:commented:issue' })
    expect(up.headers.get('X-Jira-App-Token')).toBe('app-system-token')
    expect(up.headers.get('X-Jira-Account')).toBe(ACCOUNT)
    expect(up.headers.get('X-Jira-Issue')).toBe('SAM1-7')
    expect(up.headers.get('X-Jira-Comment')).toBe('10001')
    expect(up.headers.get('X-Jira-App-Account')).toBe(APP_ACCOUNT)
    expect(up.headers.get('X-Agents-Session')).toBe(SHARED)
    const jwks = await (await call('/.well-known/jwks.json', oauthEnv)).json()
    const { payload } = await jwtVerify(up.headers.get('X-User-Access-Token')!, createLocalJWKSet(jwks as never), { audience: SNOWFLAKE })
    expect(payload.sub).toBe('ada@example.com')
  })

  it('forwards an @mention of the app, and no JWT in service modes', async () => {
    const mention = { ...commented('hey @Snowflake Agent'), eventType: 'avi:jira:mentioned:comment', mentionedAccountIds: [APP_ACCOUNT] }
    expect((await deliver({ body: mention, env: patEnv })).status).toBe(200)
    const up = await lastUpstream()
    expect(up.headers.get('X-Jira-Account')).toBe(ACCOUNT)
    expect(up.headers.get('X-User-Access-Token')).toBeNull()
  })

  it('drops comments that do not ask for the bot, the app\'s own comments and a spoofed author, without calling SPCS', async () => {
    const mentionOther = { ...commented('hi'), eventType: 'avi:jira:mentioned:comment', mentionedAccountIds: ['someone-else'] }
    for (const body of [commented('just a normal comment'), mentionOther, commented('/snowflake hi', APP_ACCOUNT), { eventType: 'x' }]) {
      const res = await deliver({ body })
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('')
    }
    commentAuthor = 'someone-else'
    expect((await deliver()).status).toBe(200)
    expect(upstreamCalls()).toHaveLength(0)
  })

  it('honours JIRA_BOT_TRIGGER', async () => {
    expect((await deliver({ body: commented('!ask what?'), env: { ...oauthEnv, JIRA_BOT_TRIGGER: '!ask' } })).status).toBe(200)
    expect(upstreamCalls()).toHaveLength(1)
  })

  it('forwards an identity failure instead of a token when the email is hidden', async () => {
    botUser = () => Response.json({ accountId: ACCOUNT })
    expect((await deliver()).status).toBe(200)
    const up = await lastUpstream()
    expect(up.headers.get('X-User-Access-Token')).toBeNull()
    expect(up.headers.get('X-Jira-Identity-Failure')).toBe('email-hidden')
    expect((await deliver({ env: { ...oauthEnv, JIRA_USER_MAP: JSON.stringify({ [ACCOUNT]: 'ADA_SVC' }) } })).status).toBe(200)
    expect((await lastUpstream()).headers.get('X-User-Access-Token')).not.toBeNull()
  })

  it('accepts a retried delivery reusing the same FIT (the server dedupes on the comment id)', async () => {
    const fit = await forge.sign({ claims: { principal: undefined }, module: TRIGGER_MODULE_KEY })
    expect((await deliver({ fit })).status).toBe(200)
    expect((await deliver({ fit })).status).toBe(200)
    expect(upstreamCalls()).toHaveLength(2)
  })

  it('refuses a browser Origin, a missing or bad FIT, a missing app token and GET', async () => {
    expect((await deliver({ origin: FORGE_ORIGIN })).status).toBe(403)
    expect((await deliver({ fit: null })).status).toBe(401)
    expect((await deliver({ fit: await forge.sign({ claims: { app: { installationId: 'ari:x', apiBaseUrl: API_BASE, environment: { type: 'PRODUCTION' } } } }) })).status).toBe(403)
    expect((await deliver({ systemToken: null })).status).toBe(400)
    expect((await deliver({ method: 'GET' })).status).toBe(405)
    expect(upstreamCalls()).toHaveLength(0)
  })
})

describe('POST /api/jira/events (J-2, J-4)', () => {
  const body = JSON.stringify({
    eventType: 'avi:jira:commented:issue',
    issue: { key: 'SAM1-7' },
    comment: { id: '10001', author: { accountId: ACCOUNT }, body: '/snowflake hi' },
  })
  const deliver = async (fit: string, env: JiraEdgeEnv = patEnv, systemToken = 'app-system-token') =>
    call(EVENTS_PATH, env, { method: 'POST', headers: { Authorization: `Bearer ${fit}`, 'x-forge-oauth-system': systemToken, 'Content-Type': 'application/json' }, body })

  it('refuses a UI module FIT (a user principal or another module key)', async () => {
    expect((await deliver(await forge.sign({ module: TRIGGER_MODULE_KEY }))).status).toBe(403)
    expect((await deliver(await forge.sign({ claims: { principal: undefined } }))).status).toBe(403)
    expect((await deliver(await forge.sign({ claims: { principal: undefined }, module: null }))).status).toBe(403)
    expect((await deliver(await forge.sign({ claims: { principal: undefined }, module: PORTAL_MODULE_KEY }))).status).toBe(403)
    expect(upstreamCalls()).toHaveLength(0)
  })

  it('drops a delivery whose token is not the app\'s own, and never caches that account', async () => {
    appMyself = () => Response.json({ accountId: ACCOUNT, accountType: 'atlassian' })
    const trigger = () => forge.sign({ claims: { principal: undefined }, module: TRIGGER_MODULE_KEY })
    expect((await deliver(await trigger())).status).toBe(200)
    expect(upstreamCalls()).toHaveLength(0)
    appMyself = () => Response.json({ accountId: APP_ACCOUNT, accountType: 'app' })
    expect((await deliver(await trigger())).status).toBe(200)
    expect((await lastUpstream()).headers.get('X-Jira-App-Account')).toBe(APP_ACCOUNT)
  })

  it('answers 503 when Jira cannot prove the app account, so Forge retries', async () => {
    appMyself = () => new Response(null, { status: 503 })
    expect((await deliver(await forge.sign({ claims: { principal: undefined }, module: TRIGGER_MODULE_KEY }))).status).toBe(503)
  })

  it.each([['customer'], ['app'], [undefined]])('drops a comment by a %s account (JSM customers never drive the bot)', async (type) => {
    commentAuthorType = type
    expect((await deliver(await forge.sign({ claims: { principal: undefined }, module: TRIGGER_MODULE_KEY }))).status).toBe(200)
    expect(upstreamCalls()).toHaveLength(0)
  })
})

describe('GET /.well-known/jwks.json', () => {
  it('publishes keys in external-oauth only, and only for GET', async () => {
    const res = await call('/.well-known/jwks.json', oauthEnv)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('max-age=300')
    expect(((await res.json()) as { keys: { kid: string }[] }).keys.map((k) => k.kid)).toEqual(['k1'])
    expect((await call('/.well-known/jwks.json', patEnv)).status).toBe(404)
    expect((await call('/.well-known/jwks.json', oauthEnv, { method: 'POST' })).status).toBe(405)
  })
})

describe('JSM portal sessions', () => {
  const portalEnv = () => ({ ...oauthEnv, JIRA_PORTAL_AUTH_MODE: 'keypair-service' })
  const mintPortal = async (env: JiraEdgeEnv, module?: string, surface: unknown = 'portal') =>
    call('/session/forge', env, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await forge.sign({ module })}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(surface === undefined ? {} : { surface }),
    })

  it('mints a portal session without any Jira lookup and tags every forward', async () => {
    const res = await mintPortal(portalEnv())
    expect(res.status).toBe(200)
    const { session } = (await res.json()) as { session: string }
    expect(await openJiraSession(session, SECRET)).toEqual({ m: 'svc', a: ACCOUNT, i: INSTALL, p: true })
    expect(fetchMock).not.toHaveBeenCalled()
    expect((await call('/api/agents', portalEnv(), { headers: { Origin: FORGE_ORIGIN, 'X-Edge-Session': session } })).status).toBe(200)
    const up = await lastUpstream()
    expect(up.headers.get('X-Jira-Portal')).toBe('1')
    expect(up.headers.get('X-User-Access-Token')).toBeNull()
  })

  it('refuses the portal when it is off, including a session minted before it was turned off', async () => {
    expect((await mintPortal(oauthEnv)).status).toBe(409)
    const { session } = (await (await mintPortal(portalEnv())).json()) as { session: string }
    expect((await call('/api/agents', oauthEnv, { headers: { Origin: FORGE_ORIGIN, 'X-Edge-Session': session } })).status).toBe(401)
  })

  it('takes the portal surface from the signed module, not the body (J-1)', async () => {
    for (const env of [patEnv, { ...patEnv, JIRA_AUTH_MODE: 'keypair-service' }, oauthEnv]) {
      const on = { ...env, JIRA_PORTAL_AUTH_MODE: 'keypair-service' }
      for (const surface of [undefined, 'issue', 'global']) {
        const res = await mintPortal(on, PORTAL_MODULE_KEY, surface)
        expect(res.status).toBe(200)
        expect(await openJiraSession(((await res.json()) as { session: string }).session, SECRET)).toMatchObject({ m: 'svc', p: true })
        // Portal off: the portal module gets nothing, whatever the body says.
        expect((await mintPortal(env, PORTAL_MODULE_KEY, surface)).status).toBe(409)
      }
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a session for the trigger module, an unknown module or no module', async () => {
    for (const module of [TRIGGER_MODULE_KEY, 'something-else', null]) {
      expect((await mint(patEnv, {}, await forge.sign({ module }))).status).toBe(403)
    }
  })
})
