import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KvLike } from '@snowflake-agents-embed/edge-core/account-link'
import type { EdgeRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { createSlackRoute, WEBHOOK_LIMIT, type SlackEdgeEnv } from './proxy'
import { EDGE_SESSION_HEADER, mintSlackSession, slackLink } from './session'
import { slackSignature } from './signature'
import type { FetchFn } from './idp'

const SIGNING = 'signing-secret'
const SECRET = 'e'.repeat(40)
const LINK_SECRET = 'l'.repeat(40)
const ID = { t: 'T1', u: 'U1' }

function memKv(): KvLike & { size: () => number } {
  const m = new Map<string, string>()
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    size: () => m.size,
  }
}

let upstream: ReturnType<typeof vi.fn<(r: Request) => Promise<Response>>>
let idpFetch: ReturnType<typeof vi.fn<FetchFn>>
let kv: ReturnType<typeof memKv>
const rt = (): EdgeRuntime => ({ upstreamFetch: upstream, clientIp: () => null, requireBotVerify: false })

function env(overrides: Partial<SlackEdgeEnv> = {}): SlackEdgeEnv {
  return {
    SPCS_BASE: 'https://spcs.example',
    SPCS_PAT: 'pat',
    SLACK_AUTH_MODE: 'snowflake-oauth',
    SLACK_SIGNING_SECRET: SIGNING,
    EDGE_SESSION_SECRET: SECRET,
    BOT_LINK_SECRET: LINK_SECRET,
    BOT_LINKS: kv,
    EDGE_PUBLIC_URL: 'https://edge.example',
    SNOWFLAKE_ACCOUNT_URL: 'https://acct.snowflakecomputing.com',
    SNOWFLAKE_OAUTH_CLIENT_ID: 'id',
    SNOWFLAKE_OAUTH_CLIENT_SECRET: 'secret',
    SLACK_TEAM_ID: 'T1',
    SLACK_SHARED_SECRET: 'shared',
    ...overrides,
  }
}

const route = createSlackRoute({ fetch: (i, init) => idpFetch(i, init) })
const call = (req: Request, e = env()) => route(req, e, rt()) as Promise<Response>

async function signed(path: string, body: string | Uint8Array, extra: Record<string, string> = {}, ts = Math.floor(Date.now() / 1000)) {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
  return new Request(`https://edge.example${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Slack-Request-Timestamp': String(ts),
      'X-Slack-Signature': await slackSignature(SIGNING, String(ts), bytes),
      ...extra,
    },
    body: bytes,
  })
}

const event = (e: Record<string, unknown> = { type: 'app_mention', user: 'U1', text: 'hi' }) =>
  JSON.stringify({ type: 'event_callback', team_id: 'T1', event: e })

const deny = (keys: string[]) => ({ limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) })
const sent = (i = 0) => upstream.mock.calls[i][0]
const link = (atExp = Math.floor(Date.now() / 1000) + 3600) => slackLink.saveLink(kv, ID, { rt: 'rt', at: 'user-at', atExp }, LINK_SECRET)

beforeEach(() => {
  upstream = vi.fn(async () => new Response('ok'))
  idpFetch = vi.fn<FetchFn>(async () => Response.json({ access_token: 'fresh-at', expires_in: 600 }))
  kv = memKv()
})

describe('Slack webhooks', () => {
  it('401s a bad signature without calling upstream', async () => {
    const req = await signed('/api/slack/events', event())
    const tampered = new Request(req.url, { method: 'POST', headers: req.headers, body: event({ user: 'U2' }) })
    expect((await call(tampered)).status).toBe(401)
    const stale = await signed('/api/slack/events', event(), {}, Math.floor(Date.now() / 1000) - 301)
    expect((await call(stale)).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('answers url_verification at the edge', async () => {
    const res = await call(await signed('/api/slack/events', JSON.stringify({ type: 'url_verification', challenge: 'abc' })))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ challenge: 'abc' })
    const bad = await call(await signed('/api/slack/events', JSON.stringify({ type: 'url_verification' })))
    expect(bad.status).toBe(400)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('413s an oversize body and 400s invalid UTF-8', async () => {
    expect((await call(await signed('/api/slack/commands', 'x'.repeat(65_537)))).status).toBe(413)
    expect((await call(await signed('/api/slack/events', new Uint8Array([0x7b, 0xff, 0x7d])))).status).toBe(400)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('405s a non-POST and 500s without a signing secret, shared secret or team id', async () => {
    expect((await call(new Request('https://edge.example/api/slack/events'))).status).toBe(405)
    expect((await call(await signed('/api/slack/events', event()), env({ SLACK_SIGNING_SECRET: undefined }))).status).toBe(500)
    expect((await call(await signed('/api/slack/events', event()), env({ SLACK_SHARED_SECRET: undefined }))).status).toBe(500)
    expect((await call(await signed('/api/slack/events', event()), env({ SLACK_TEAM_ID: undefined }))).status).toBe(500)
    expect((await call(await signed('/api/slack/events', event()), env({ SLACK_AUTH_MODE: 'bogus' }))).status).toBe(500)
  })

  it('forwards the exact body and Slack headers, strips client credentials, attaches a link code when unlinked', async () => {
    const body = event()
    const res = await call(
      await signed('/api/slack/events', body, {
        'X-Slack-Retry-Num': '1',
        'X-Slack-Retry-Reason': 'http_timeout',
        'X-User-Access-Token': 'forged',
        'X-Agents-Session': 'forged',
        'X-Link-Code': 'forged',
      }),
    )
    expect(res.status).toBe(200)
    const r = sent()
    expect(r.url).toBe('https://spcs.example/api/slack/events')
    expect(await r.text()).toBe(body)
    expect(r.headers.get('X-Slack-Retry-Num')).toBe('1')
    expect(r.headers.get('X-Slack-Retry-Reason')).toBe('http_timeout')
    expect(r.headers.get('X-Slack-Signature')).toMatch(/^v0=/)
    expect(r.headers.get('X-User-Access-Token')).toBeNull()
    expect(r.headers.get('X-Agents-Session')).toBe('shared')
    const code = r.headers.get('X-Link-Code') as string
    expect(code).not.toBe('forged')
    expect(await slackLink.openLinkCode(code, LINK_SECRET)).toMatchObject(ID)
  })

  it('takes the user of assistant_thread_started from the thread', async () => {
    const started = event({ type: 'assistant_thread_started', assistant_thread: { user_id: 'U1', channel_id: 'D1', thread_ts: '1.2' } })
    await call(await signed('/api/slack/events', started))
    expect(await slackLink.openLinkCode(sent().headers.get('X-Link-Code') as string, LINK_SECRET)).toMatchObject(ID)
  })

  it('acks and drops another workspace (or none) without a link lookup', async () => {
    const other = JSON.stringify({ type: 'event_callback', team_id: 'T2', event: { type: 'app_mention', user: 'U1' } })
    const form = { 'Content-Type': 'application/x-www-form-urlencoded' }
    for (const req of [
      await signed('/api/slack/events', other),
      await signed('/api/slack/events', JSON.stringify({ type: 'event_callback', event: { user: 'U1' } })),
      await signed('/api/slack/commands', 'team_id=T2&user_id=U1&text=hi', form),
    ]) {
      const res = await call(req)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('')
    }
    expect(upstream).not.toHaveBeenCalled()
    expect(idpFetch).not.toHaveBeenCalled()
  })

  it('drops a team over its rate limit with an empty 200 before any link lookup', async () => {
    const keys: string[] = []
    const res = await call(await signed('/api/slack/events', event()), env({ RATE_LIMIT_WEBHOOK: deny(keys) }))
    expect([res.status, await res.text()]).toEqual([200, ''])
    expect(keys).toEqual(['team:T1'])
    expect(upstream).not.toHaveBeenCalled()
  })

  it('counts webhooks in memory without a binding', async () => {
    const own = createSlackRoute({ fetch: (i, init) => idpFetch(i, init) })
    const e = env({ SLACK_AUTH_MODE: 'pat' })
    for (let i = 0; i < WEBHOOK_LIMIT.max; i++) await own(await signed('/api/slack/events', event()), e, rt())
    const res = (await own(await signed('/api/slack/events', event()), e, rt())) as Response
    expect([res.status, await res.text()]).toEqual([200, ''])
    expect(upstream).toHaveBeenCalledTimes(WEBHOOK_LIMIT.max)
  })

  it('attaches the linked user token instead of a link code', async () => {
    await link()
    await call(await signed('/api/slack/events', event()))
    expect(sent().headers.get('X-User-Access-Token')).toBe('user-at')
    expect(sent().headers.get('X-Link-Code')).toBeNull()
  })

  it('reads the identity from commands and interactivity forms', async () => {
    await link()
    const form = { 'Content-Type': 'application/x-www-form-urlencoded' }
    await call(await signed('/api/slack/commands', 'team_id=T1&user_id=U1&text=hi', form))
    expect(sent(0).headers.get('X-User-Access-Token')).toBe('user-at')
    expect(sent(0).headers.get('Content-Type')).toBe('application/x-www-form-urlencoded')
    const payload = encodeURIComponent(JSON.stringify({ type: 'block_actions', user: { id: 'U1', team_id: 'T1' } }))
    await call(await signed('/api/slack/interactivity', `payload=${payload}`, form))
    expect(sent(1).headers.get('X-User-Access-Token')).toBe('user-at')
    const teamPayload = encodeURIComponent(JSON.stringify({ team: { id: 'T1' }, user: { id: 'U1' } }))
    await call(await signed('/api/slack/interactivity', `payload=${teamPayload}`, form))
    expect(sent(2).headers.get('X-User-Access-Token')).toBe('user-at')
  })

  it('attaches nothing for bot events, app-level events or service modes', async () => {
    await call(await signed('/api/slack/events', event({ type: 'message', bot_id: 'B1', user: 'U1' })))
    await call(await signed('/api/slack/events', JSON.stringify({ type: 'app_rate_limited', team_id: 'T1' })))
    await call(await signed('/api/slack/events', event()), env({ SLACK_AUTH_MODE: 'pat' }))
    for (let i = 0; i < 3; i++) {
      expect(sent(i).headers.get('X-User-Access-Token')).toBeNull()
      expect(sent(i).headers.get('X-Link-Code')).toBeNull()
    }
  })

  it('unlinks on X-Unlink: 1 and never relays the header', async () => {
    await link()
    upstream.mockResolvedValueOnce(new Response('ok', { headers: { 'X-Unlink': '1' } }))
    const res = await call(await signed('/api/slack/events', event()))
    expect(res.headers.get('X-Unlink')).toBeNull()
    expect(await slackLink.hasLink(kv, ID, LINK_SECRET)).toBe(false)
  })

  it('refreshes an expired access token, and forwards X-Link-Transient (never a 5xx) on a transient failure', async () => {
    await link(0)
    await call(await signed('/api/slack/events', event()))
    expect(sent(0).headers.get('X-User-Access-Token')).toBe('fresh-at')
    expect(idpFetch.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal)
    await link(0)
    idpFetch.mockResolvedValueOnce(new Response('', { status: 503 }))
    const res = await call(await signed('/api/slack/events', event()))
    expect(res.status).toBe(200)
    expect(sent(1).headers.get('X-Link-Transient')).toBe('1')
    expect(sent(1).headers.get('X-User-Access-Token')).toBeNull()
    expect(sent(1).headers.get('X-Link-Code')).toBeNull()
    expect(await slackLink.hasLink(kv, ID, LINK_SECRET)).toBe(true)
  })

  it('drops the link on a permanent refresh failure and sends a link code', async () => {
    await link(0)
    idpFetch.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
    await call(await signed('/api/slack/events', event()))
    expect(sent().headers.get('X-Link-Code')).toBeTruthy()
    expect(await slackLink.hasLink(kv, ID, LINK_SECRET)).toBe(false)
  })

  it('500s per-user webhooks without the link store or IdP config', async () => {
    expect((await call(await signed('/api/slack/events', event()), env({ BOT_LINKS: undefined }))).status).toBe(500)
    expect((await call(await signed('/api/slack/events', event()), env({ BOT_LINK_SECRET: undefined }))).status).toBe(500)
    expect((await call(await signed('/api/slack/events', event()), env({ SNOWFLAKE_OAUTH_CLIENT_ID: undefined }))).status).toBe(500)
  })
})

describe('SPA /api', () => {
  const spa = (session: string | null, init: { origin?: string | null; method?: string; site?: string } = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (init.origin !== null) headers.Origin = init.origin ?? 'https://edge.example'
    if (init.site) headers['Sec-Fetch-Site'] = init.site
    if (session) headers[EDGE_SESSION_HEADER] = session
    const method = init.method ?? 'POST'
    return new Request('https://edge.example/api/agent/run', { method, headers, body: method === 'POST' ? '{}' : undefined })
  }
  const session = async () => (await mintSlackSession({ ...ID, a: Math.floor(Date.now() / 1000) }, SECRET)).session

  it('401s without a valid session', async () => {
    expect((await call(spa(null))).status).toBe(401)
    expect((await call(spa('junk'))).status).toBe(401)
    expect((await call(spa(await session()), env({ EDGE_SESSION_SECRET: undefined }))).status).toBe(500)
  })

  it('403s a foreign, null or missing Origin (except a same-origin GET)', async () => {
    const s = await session()
    for (const origin of ['https://evil.example', 'null', null]) expect((await call(spa(s, { origin }))).status).toBe(403)
    await link()
    expect((await call(spa(s, { origin: null, method: 'GET', site: 'same-origin' }))).status).toBe(200)
    expect((await call(spa(s, { origin: null, method: 'GET', site: 'cross-site' }))).status).toBe(403)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('answers link_required when unlinked, and attaches the user token when linked', async () => {
    const s = await session()
    const res = await call(spa(s))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'link_required' })
    await link()
    expect((await call(spa(s, { origin: 'https://edge.example' }))).status).toBe(200)
    expect(sent().headers.get('X-User-Access-Token')).toBe('user-at')
    expect(sent().headers.get('X-Agents-Session')).toBe('shared')
    expect(sent().headers.get(EDGE_SESSION_HEADER)).toBeNull()
  })

  it('503s the SPA (not a webhook) on a transient refresh failure', async () => {
    await link(0)
    idpFetch.mockResolvedValueOnce(new Response('', { status: 503 }))
    const res = await call(spa(await session()))
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('5')
  })

  it('sends X-Agents-Session in service modes', async () => {
    const s = await session()
    await call(spa(s), env({ SLACK_AUTH_MODE: 'keypair-service', SLACK_SHARED_SECRET: 'shared' }))
    expect(sent().headers.get('X-Agents-Session')).toBe('shared')
    expect(sent().headers.get('X-User-Access-Token')).toBeNull()
    expect((await call(spa(s), env({ SLACK_AUTH_MODE: 'pat', SLACK_SHARED_SECRET: undefined }))).status).toBe(500)
  })

  it('names the session user upstream for the server membership gate, ignoring client copies (S-1)', async () => {
    const s = await session()
    const req = spa(s)
    req.headers.set('X-Slack-User', 'UFORGED')
    req.headers.set('X-Slack-Team', 'TFORGED')
    await call(req, env({ SLACK_AUTH_MODE: 'pat', SLACK_SHARED_SECRET: 'shared' }))
    expect(sent().headers.get('X-Slack-Team')).toBe('T1')
    expect(sent().headers.get('X-Slack-User')).toBe('U1')
  })

  it('429s a user over the API rate limit', async () => {
    const keys: string[] = []
    const res = await call(spa(await session()), env({ RATE_LIMIT_API: deny(keys) }))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(keys).toEqual(['user:T1:U1'])
    expect(upstream).not.toHaveBeenCalled()
  })

  it('allows a configured ALLOWED_ORIGIN', async () => {
    await call(spa(await session(), { origin: 'https://app.example' }), env({ SLACK_AUTH_MODE: 'pat', SLACK_SHARED_SECRET: 's', ALLOWED_ORIGIN: 'https://app.example' }))
    expect(upstream).toHaveBeenCalledTimes(1)
  })
})

describe('routing', () => {
  it('405s non-GET link routes and leaves unknown paths to static assets', async () => {
    expect((await call(new Request('https://edge.example/link/start', { method: 'POST' }))).status).toBe(405)
    expect(route(new Request('https://edge.example/index.html'), env(), rt())).toBeNull()
  })

  it('routes /session/refresh and /session/redeem as POST only', async () => {
    for (const path of ['/session/refresh', '/session/redeem']) {
      expect((await call(new Request(`https://edge.example${path}`))).status).toBe(405)
      expect((await call(new Request(`https://edge.example${path}`, { method: 'POST' }))).status).toBe(403)
    }
  })
})
