/**
 * edge-local: the real Node edge in front of a stub upstream, no Slack and no Snowflake.
 * Covers the webhook path (signature, team pin, url_verification), the SPA path (edge session,
 * X-Agents-Session, the service PAT), one-time sign-in codes and boot-time refusals.
 */
import { expect, test } from '@playwright/test'
import { mintRedeemCode, mintSlackSession } from '../../../../packages/slack-edge/src/session.ts'
import {
  ALLOWED,
  bootFailure,
  slackSign,
  startEdge,
  startUpstream,
  stubDist,
  STUB_EDGE_SECRET,
  STUB_PAT,
  STUB_SHARED_SECRET,
  STUB_SIGNING_SECRET,
  TEAM,
  type Edge,
  type Upstream,
} from './stack'

test.describe.configure({ mode: 'serial' })

let up: Upstream
let edge: Edge
const dist = stubDist()

const baseEnv = (spcsBase: string): Record<string, string> => ({
  SLACK_AUTH_MODE: 'pat',
  SPCS_BASE: spcsBase,
  SPCS_PAT: STUB_PAT,
  EDGE_SESSION_SECRET: STUB_EDGE_SECRET,
  SLACK_SHARED_SECRET: STUB_SHARED_SECRET,
  SLACK_SIGNING_SECRET: STUB_SIGNING_SECRET,
  SLACK_TEAM_ID: TEAM,
  ALLOWED_ORIGIN: ALLOWED,
  SLACK_DIST_ROOT: dist,
})

test.beforeAll(async () => {
  up = await startUpstream()
  edge = await startEdge(baseEnv(up.base))
})
test.afterAll(async () => {
  await edge?.stop()
  await up?.close()
})

const lastSeen = (prefix: string) => [...up.seen].reverse().find((s) => s.path.startsWith(prefix))
const event = (team: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'event_callback', team_id: team, event_id: `Ev${Math.random().toString(36).slice(2)}`, event: { type: 'app_mention', user: 'U1', text: 'hi' }, ...extra })
const hook = (body: string, headers: Record<string, string> = slackSign(body)) =>
  fetch(`${edge.origin}/api/slack/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })
const session = async () => (await mintSlackSession({ t: TEAM, u: 'U1', a: Math.floor(Date.now() / 1000) }, STUB_EDGE_SECRET)).session
const api = (path: string, init: RequestInit = {}) => fetch(`${edge.origin}${path}`, init)

test('S1 a signed webhook for the pinned team is forwarded with the shared secret and Slack headers', async () => {
  const body = event(TEAM)
  const before = up.seen.length
  const res = await hook(body, { ...slackSign(body), 'X-Slack-Retry-Num': '1', 'X-Slack-Retry-Reason': 'http_timeout' })
  expect(res.status).toBe(200)
  expect(up.seen.length).toBe(before + 1)
  const seen = lastSeen('/api/slack/events')!
  expect(seen.body).toBe(body)
  expect(seen.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
  expect(seen.headers['x-slack-signature']).toMatch(/^v0=/)
  expect(seen.headers['x-slack-retry-num']).toBe('1')
  expect(seen.headers['authorization']).toBe(`Snowflake Token="${STUB_PAT}"`)
  // Service mode: no per-user identity headers.
  expect(seen.headers['x-user-access-token']).toBeUndefined()
  expect(seen.headers['x-link-code']).toBeUndefined()
  expect(res.headers.get('set-cookie')).toBeNull()
})

test('S2 another team is acked with an empty 200 and never forwarded', async () => {
  const before = up.seen.length
  const body = event('T2OTHER')
  const res = await hook(body)
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('')
  expect(up.seen.length).toBe(before)
})

test('S3 a bad or stale signature is 401 and never forwarded', async () => {
  const before = up.seen.length
  const body = event(TEAM)
  expect((await hook(body, slackSign(body, 'w'.repeat(32)))).status).toBe(401)
  expect((await hook(body, slackSign(body, STUB_SIGNING_SECRET, Math.floor(Date.now() / 1000) - 3600))).status).toBe(401)
  expect((await hook(body, {})).status).toBe(401)
  expect(up.seen.length).toBe(before)
})

test('S4 url_verification is answered at the edge', async () => {
  const before = up.seen.length
  const body = JSON.stringify({ type: 'url_verification', challenge: 'chal-123' })
  const res = await hook(body)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ challenge: 'chal-123' })
  expect(up.seen.length).toBe(before)
})

test('S5 the SPA API needs an edge session', async () => {
  const before = up.seen.length
  expect((await api('/api/agents', { headers: { Origin: ALLOWED } })).status).toBe(401)
  expect((await api('/api/agents', { headers: { Origin: ALLOWED, 'X-Edge-Session': 'forged' } })).status).toBe(401)
  expect(up.seen.length).toBe(before)
})

test('S6 a session forwards with the PAT and the real shared secret, and no upstream cookie leaks', async () => {
  const res = await api('/api/agents', { headers: { Origin: ALLOWED, 'X-Edge-Session': await session(), 'X-Agents-Session': 'forged-by-browser' } })
  expect(res.status).toBe(200)
  expect(res.headers.get('set-cookie')).toBeNull()
  const seen = lastSeen('/api/agents')!
  expect(seen.headers['x-agents-session']).toBe(STUB_SHARED_SECRET)
  expect(seen.headers['authorization']).toBe(`Snowflake Token="${STUB_PAT}"`)
  expect(seen.headers['x-edge-session']).toBeUndefined()
  expect(edge.output()).not.toContain(STUB_PAT)
  expect(edge.output()).not.toContain(STUB_SHARED_SECRET)
})

test('S7 a foreign or null Origin is refused on the API', async () => {
  const s = await session()
  expect((await api('/api/agents', { headers: { Origin: 'https://evil.example', 'X-Edge-Session': s } })).status).toBe(403)
  expect((await api('/api/agents', { headers: { Origin: 'null', 'X-Edge-Session': s } })).status).toBe(403)
})

test('S8 a sign-in code redeems once, only from an allowed Origin', async () => {
  const code = await mintRedeemCode({ t: TEAM, u: 'U1', n: 'E2E User', a: Math.floor(Date.now() / 1000) }, STUB_EDGE_SECRET)
  const redeem = (origin: string | null) =>
    api('/session/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ code }) })
  expect((await redeem('https://evil.example')).status).toBe(403)
  expect((await redeem('null')).status).toBe(403)
  expect((await redeem(null)).status).toBe(403)
  const ok = await redeem(ALLOWED)
  expect(ok.status).toBe(200)
  const body = (await ok.json()) as { session: string; expiresIn: number; userName?: string }
  expect(body.session).toBeTruthy()
  expect(body.userName).toBe('E2E User')
  expect((await redeem(ALLOWED)).status).toBe(401)

  // The redeemed session works on the API and refreshes.
  expect((await api('/api/agents', { headers: { Origin: ALLOWED, 'X-Edge-Session': body.session } })).status).toBe(200)
  const r = await api('/session/refresh', { method: 'POST', headers: { Origin: ALLOWED, 'X-Edge-Session': body.session } })
  expect(r.status).toBe(200)
  expect(((await r.json()) as { session: string }).session).toBeTruthy()
})

test('S9 a session signed in over 12 h ago must sign in again', async () => {
  const old = (await mintSlackSession({ t: TEAM, u: 'U1', a: Math.floor(Date.now() / 1000) - 13 * 3600 }, STUB_EDGE_SECRET)).session
  const r = await api('/session/refresh', { method: 'POST', headers: { Origin: ALLOWED, 'X-Edge-Session': old } })
  expect(r.status).toBe(401)
  expect(await r.json()).toEqual({ error: 'reauth_required' })
})

test('S10 reserved and link paths', async () => {
  const s = await session()
  for (const p of ['/api/token', '/api/%74oken', '/api/token/exchange']) {
    expect((await api(p, { headers: { Origin: ALLOWED, 'X-Edge-Session': s } })).status, p).toBe(404)
  }
  expect((await api('/link/start', { method: 'POST' })).status).toBe(405)
  expect((await api('/session/refresh')).status).not.toBe(200)
})

test('B1 the edge refuses to boot with a short secret or an unknown mode', async () => {
  const short = await bootFailure({ ...baseEnv(up.base), PUBLIC_ORIGIN: 'http://localhost:1', EDGE_SESSION_SECRET: 'short' })
  expect(short.code).not.toBe(0)
  expect(short.output).toContain('EDGE_SESSION_SECRET must be at least 32 characters')
  const mode = await bootFailure({ ...baseEnv(up.base), PUBLIC_ORIGIN: 'http://localhost:1', SLACK_AUTH_MODE: 'nope' })
  expect(mode.code).not.toBe(0)
  expect(mode.output).toContain('SLACK_AUTH_MODE must be')
})

test('B2 the edge refuses to boot without the signing secret, shared secret or team', async () => {
  for (const key of ['SLACK_SIGNING_SECRET', 'SLACK_SHARED_SECRET', 'SLACK_TEAM_ID']) {
    const env: Record<string, string> = { ...baseEnv(up.base), PUBLIC_ORIGIN: 'http://localhost:1' }
    delete env[key]
    const r = await bootFailure(env)
    expect(r.code, key).not.toBe(0)
    expect(r.output, key).toContain(key)
  }
  expect(edge.output()).not.toContain(STUB_PAT)
})
