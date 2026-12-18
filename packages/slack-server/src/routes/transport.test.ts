// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ack } from '../bot/deps.js'
import { createDispatcher, SeenEvents, type Dispatcher, type Inbound } from '../bot/dispatch.js'
import { buildApp, defaultDeps } from '../index.js'
import { startSocketMode, type SocketLike } from '../slack/socket.js'
import { signSlackRequest } from '../slack/verify.js'
import { EnvInstallationStore } from '../state/installation.js'
import { config, EDGE, FakeSlack, makeDeps, OAUTH_ENV, PAT_ENV, SHARED_SECRET, SIGNING_SECRET, tick } from '../test/helpers.js'
import { createSlidingWindow, type SlidingWindow } from '@snowflake-agents-embed/cortex-server/http/sliding-window'
import { registerSlackWebhooks, scheduleInBackground } from './webhooks.js'

let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
})

const homeEvent = (id = 'Ev1', team = 'T1'): Inbound => ({
  kind: 'event',
  body: { type: 'event_callback', team_id: team, event_id: id, event: { type: 'app_home_opened', user: 'U1', tab: 'home' } },
})

describe('SeenEvents', () => {
  it('claims once within the TTL and evicts the oldest', () => {
    let t = 0
    const s = new SeenEvents(() => t, 2)
    expect([s.claim('a'), s.claim('a')]).toEqual([true, false])
    t = 61 * 60_000
    expect(s.claim('a')).toBe(true)
    s.claim('b')
    s.claim('c')
    expect(s.claim('a')).toBe(true)
  })
})

describe('createDispatcher', () => {
  it('routes an event, then drops its retry', async () => {
    const deps = makeDeps()
    const d = createDispatcher(deps)
    await (await d.dispatch(homeEvent(), new Headers())).work?.()
    expect(deps.fake.methods()).toEqual(['users.info', 'views.publish'])
    expect(await d.dispatch(homeEvent(), new Headers())).toEqual({})
  })

  it('claims an event durably, so a second replica acks but skips the work', async () => {
    const deps = makeDeps()
    const a = await createDispatcher(deps).dispatch(homeEvent('EvR'), new Headers())
    const b = await createDispatcher(deps).dispatch(homeEvent('EvR'), new Headers())
    expect(b.work).toBeDefined()
    await a.work?.()
    await b.work?.()
    expect(deps.fake.methods()).toEqual(['users.info', 'views.publish'])
    const late = await createDispatcher(deps).dispatch(homeEvent('EvS'), new Headers())
    await deps.installations.revoke('T1')
    await late.work?.()
    expect(deps.fake.methods()).toEqual(['users.info', 'views.publish'])
  })

  it('refuses guests and Slack Connect users politely, without running the handler (S-1)', async () => {
    const mention = (user_team?: string): Inbound => ({
      kind: 'event',
      body: { type: 'event_callback', team_id: 'T1', event_id: `M${user_team ?? ''}${Math.random()}`, event: { type: 'app_mention', user: 'U9', channel: 'C1', ts: '1.1', text: '<@UBOT> revenue?', ...(user_team ? { user_team } : {}) } },
    })
    for (const user of [{ team_id: 'T1', is_restricted: true }, { team_id: 'T1', is_ultra_restricted: true }, { team_id: 'TOTHER' }, { team_id: 'T1', is_stranger: true }, {}]) {
      const deps = makeDeps()
      deps.fake.results['users.info'] = { user }
      await (await createDispatcher(deps).dispatch(mention(), new Headers())).work?.()
      expect(deps.fake.methods()).toEqual(['users.info', 'chat.postEphemeral'])
      expect(deps.fake.last('chat.postEphemeral')).toMatchObject({ channel: 'C1', user: 'U9', text: expect.stringContaining('full members') })
    }
    // user_team in the payload is enough: no lookup, still a polite refusal.
    const ext = makeDeps()
    await (await createDispatcher(ext).dispatch(mention('TEXT'), new Headers())).work?.()
    expect(ext.fake.methods()).toEqual(['chat.postEphemeral'])
    // A failed lookup refuses too.
    const down = makeDeps()
    down.fake.fail['users.info'] = 'ratelimited'
    await (await createDispatcher(down).dispatch(mention(), new Headers())).work?.()
    expect(down.fake.methods()).toEqual(['users.info', 'chat.postEphemeral'])
  })

  it('refuses commands, interactions and App Home for guests through their own channels', async () => {
    const deps = makeDeps()
    deps.fake.results['users.info'] = { user: { team_id: 'T1', is_restricted: true } }
    const d = createDispatcher(deps)
    const hook = 'https://hooks.slack.com/commands/x'
    await (await d.dispatch({ kind: 'command', body: { command: '/snowflake', text: 'revenue?', team_id: 'T1', user_id: 'U9', channel_id: 'C1', response_url: hook } }, new Headers())).work?.()
    await (await d.dispatch({ kind: 'interaction', body: { type: 'message_action', callback_id: 'ask_snowflake', team: { id: 'T1' }, user: { id: 'U9' }, channel: { id: 'C1' }, message: { ts: '1.1', text: 'q' }, response_url: hook } }, new Headers())).work?.()
    expect(deps.fake.responses.map((r) => r.body.text)).toEqual([expect.stringContaining('full members'), expect.stringContaining('full members')])
    await (await d.dispatch(homeEvent('EvG'), new Headers())).work?.()
    expect(JSON.stringify(deps.fake.last('views.publish'))).toContain('full members')
    expect(deps.fake.methods().filter((m) => m === 'chat.postMessage')).toHaveLength(0)
  })

  it('lets guests and external users in only when the admin allows them', async () => {
    const deps = makeDeps({ cfg: config({ ...PAT_ENV, SLACK_ALLOW_GUESTS: '1', SLACK_ALLOW_EXTERNAL_USERS: '1' }) })
    deps.fake.results['users.info'] = { user: { team_id: 'T1', is_restricted: true } }
    await (await createDispatcher(deps).dispatch(homeEvent('EvA'), new Headers())).work?.()
    expect(deps.fake.methods()).toEqual(['users.info', 'views.publish'])
    expect(JSON.stringify(deps.fake.last('views.publish'))).not.toContain('full members')
  })

  it('drops non-callbacks, other workspaces and revoked installs', async () => {
    const deps = makeDeps({ cfg: config({ ...PAT_ENV, SLACK_TEAM_ID: 'T1' }) })
    const d = createDispatcher(deps)
    expect(await d.dispatch({ kind: 'event', body: { type: 'app_rate_limited' } }, new Headers())).toEqual({})
    expect(await d.dispatch(homeEvent('Ev2', 'T2'), new Headers())).toEqual({})
    expect(await d.dispatch({ kind: 'interaction', body: { type: 'block_actions' } }, new Headers())).toEqual({})
    await deps.installations.revoke('T1')
    expect(await d.dispatch(homeEvent('Ev3'), new Headers())).toEqual({})
  })

  it('reads per-user identity from the edge headers and routes commands and interactions', async () => {
    const deps = makeDeps({ cfg: config(OAUTH_ENV) })
    const d = createDispatcher(deps)
    const cmd = await d.dispatch({ kind: 'command', body: { command: '/snowflake', text: 'agents', team_id: 'T1', user_id: 'U1' } }, new Headers({ 'X-Agents-Session': SHARED_SECRET, 'X-Link-Code': 'abc' }))
    expect(JSON.stringify(cmd.body)).toContain(`${EDGE}/link/start?code=abc`)
    const act = await d.dispatch(
      { kind: 'interaction', body: { type: 'block_actions', team: { id: 'T1' }, user: { id: 'U1' }, actions: [{ action_id: 'sign_out' }] } },
      new Headers({ 'X-Agents-Session': SHARED_SECRET, 'X-User-Access-Token': 'tok' }),
    )
    expect(act.unlink).toBe(true)
  })

  it('runs user-less events without identity and survives handler errors', async () => {
    const deps = makeDeps()
    const d = createDispatcher(deps)
    await (await d.dispatch({ kind: 'event', body: { type: 'event_callback', team_id: 'T1', event: { type: 'app_uninstalled' } } }, new Headers())).work?.()
    expect(await deps.installations.get('T1')).toBeUndefined()
    const broken = makeDeps()
    broken.installations.get = async () => {
      throw new Error('db')
    }
    expect(await createDispatcher(broken).dispatch(homeEvent(), new Headers())).toEqual({})
    expect(error).toHaveBeenCalledWith(expect.stringContaining('dispatch failed'))
  })
})

describe('registerSlackWebhooks', () => {
  function app(ack: Ack = {}, signingSecret: string | undefined = SIGNING_SECRET, teamLimit?: SlidingWindow) {
    const seen: Inbound[] = []
    const work: (() => Promise<void>)[] = []
    const dispatcher: Dispatcher = { dispatch: async (m) => (seen.push(m), ack) }
    const a = new Hono()
    registerSlackWebhooks(a, { signingSecret, dispatcher, schedule: (w) => work.push(w), teamLimit })
    const post = (path: string, body: string, headers: Record<string, string> = signSlackRequest(SIGNING_SECRET, body)) =>
      a.request(`/api/slack/${path}`, { method: 'POST', body, headers })
    return { post, seen, work }
  }

  it('answers the URL challenge and rejects bad signatures and bodies', async () => {
    const { post } = app()
    expect(await (await post('events', JSON.stringify({ type: 'url_verification', challenge: 'c' }))).json()).toEqual({ challenge: 'c' })
    expect((await post('events', JSON.stringify({ type: 'url_verification' }))).status).toBe(400)
    expect((await post('events', '{')).status).toBe(400)
    expect((await post('interactivity', 'x=1')).status).toBe(400)
    expect((await post('events', '{}', { 'X-Slack-Signature': 'v0=00', 'X-Slack-Request-Timestamp': '1' })).status).toBe(401)
    expect((await app({}, '').post('events', '{}')).status).toBe(404)
  })

  it('dispatches each kind, sets X-Unlink and schedules work after the ack', async () => {
    const work = vi.fn(async () => {})
    const { post, seen, work: queued } = app({ body: { text: 'hi' }, unlink: true, work })
    const r = await post('commands', 'command=%2Fsnowflake&text=help')
    expect(r.headers.get('X-Unlink')).toBe('1')
    expect(await r.json()).toEqual({ text: 'hi' })
    await post('interactivity', `payload=${encodeURIComponent(JSON.stringify({ type: 'block_actions' }))}`)
    await post('events', JSON.stringify({ type: 'event_callback' }))
    expect(seen.map((m) => m.kind)).toEqual(['command', 'interaction', 'event'])
    expect(queued).toHaveLength(3)
    expect(work).not.toHaveBeenCalled()
    const empty = await app().post('events', JSON.stringify({ type: 'event_callback' }))
    expect([empty.status, await empty.text()]).toEqual([200, ''])
  })

  it('drops over-limit requests per team with an empty 200', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { post, seen } = app({ body: { text: 'hi' } }, SIGNING_SECRET, createSlidingWindow({ windowMs: 60_000, max: 1 }))
    const ev = (team: string) => JSON.stringify({ type: 'event_callback', team_id: team })
    expect((await post('events', ev('T1'))).status).toBe(200)
    const dropped = await post('events', ev('T1'))
    expect([dropped.status, await dropped.text()]).toEqual([200, ''])
    await post('events', ev('T2'))
    await post('interactivity', `payload=${encodeURIComponent(JSON.stringify({ type: 'block_actions', team: { id: 'T3' } }))}`)
    await post('commands', 'command=%2Fsnowflake')
    expect(seen).toHaveLength(4)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('rate limit'))
    warn.mockRestore()
  })

  it('scheduleInBackground logs failures', async () => {
    scheduleInBackground(async () => {
      throw new Error('late')
    })
    await tick()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('late'))
  })
})

class FakeSocket implements SocketLike {
  sent: unknown[] = []
  closed = false
  private fns: Record<string, ((ev: { data?: unknown }) => void)[]> = {}
  send(d: string) {
    this.sent.push(JSON.parse(d))
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }
  addEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
    ;(this.fns[type] ??= []).push(fn)
  }
  emit(type: string, data?: unknown) {
    for (const fn of this.fns[type] ?? []) fn({ data: typeof data === 'string' || data === undefined ? data : JSON.stringify(data) })
  }
}

describe('startSocketMode', () => {
  it('acks envelopes, schedules work and reconnects with backoff', async () => {
    const appClient = new FakeSlack()
    appClient.results['apps.connections.open'] = { url: 'wss://x' }
    const sockets: FakeSocket[] = []
    const sleeps: number[] = []
    const work = vi.fn(async () => {})
    const dispatched: Inbound[] = []
    const dispatcher: Dispatcher = {
      dispatch: async (m) => (dispatched.push(m), m.kind === 'command' ? { body: { text: 'ok' }, work } : {}),
    }
    const scheduled: (() => Promise<void>)[] = []
    let release!: () => void
    const s = startSocketMode({
      appClient,
      dispatcher,
      schedule: (w) => scheduled.push(w),
      connect: () => {
        const ws = new FakeSocket()
        sockets.push(ws)
        return ws
      },
      sleep: async (ms) => {
        sleeps.push(ms)
        if (sleeps.length > 1) await new Promise<void>((r) => (release = r))
      },
    })
    await tick()
    const ws = sockets[0]!
    ws.emit('message', { type: 'hello' })
    await s.connected
    ws.emit('message', 'not json')
    ws.emit('message', { type: 'events_api' })
    ws.emit('message', { envelope_id: 'e1', type: 'slash_commands', payload: { command: '/snowflake' } })
    ws.emit('message', { envelope_id: 'e2', type: 'interactive', payload: { type: 'block_actions' } })
    ws.emit('message', { envelope_id: 'e3', type: 'events_api', payload: { type: 'event_callback' } })
    ws.emit('message', { envelope_id: 'e4', type: 'unknown' })
    await tick()
    expect(ws.sent).toEqual([{ envelope_id: 'e4' }, { envelope_id: 'e1', payload: { text: 'ok' } }, { envelope_id: 'e2' }, { envelope_id: 'e3' }])
    expect(dispatched.map((m) => m.kind)).toEqual(['command', 'interaction', 'event'])
    expect(scheduled).toHaveLength(1)

    // Slack asks for a refresh: reconnect after the first backoff step.
    ws.emit('message', { type: 'disconnect' })
    await tick()
    await tick()
    expect(sleeps).toEqual([1000])
    const ws2 = sockets[1]!
    ws2.emit('error')
    await tick()
    expect(sleeps).toEqual([1000, 2000])
    s.stop()
    release()
    await tick()
    expect(sockets).toHaveLength(2)
  })

  it('backs off when the connection cannot open, and stops cleanly', async () => {
    const appClient = new FakeSlack()
    appClient.fail['apps.connections.open'] = 'invalid_auth'
    const sleeps: number[] = []
    let s!: ReturnType<typeof startSocketMode>
    s = startSocketMode({
      appClient,
      dispatcher: { dispatch: async () => ({}) },
      schedule: () => {},
      sleep: async (ms) => {
        sleeps.push(ms)
        if (sleeps.length === 6) s.stop()
      },
    })
    for (let i = 0; i < 10; i++) await tick()
    expect(sleeps).toEqual([1000, 2000, 5000, 10_000, 30_000, 30_000])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid_auth'))
  })

  it('logs dispatch failures', async () => {
    const appClient = new FakeSlack()
    appClient.results['apps.connections.open'] = { url: 'wss://x' }
    const ws = new FakeSocket()
    const s = startSocketMode({
      appClient,
      dispatcher: { dispatch: async () => Promise.reject(new Error('boom')) },
      schedule: () => {},
      connect: () => ws,
      sleep: () => new Promise(() => {}),
    })
    await tick()
    ws.emit('message', { envelope_id: 'e', type: 'interactive', payload: {} })
    await tick()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('boom'))
    s.stop()
  })
})

describe('buildApp', () => {
  it('serves the signed webhooks through the host app, exempt from the shared body cap', async () => {
    const deps = makeDeps()
    const queued: (() => Promise<void>)[] = []
    const { app } = buildApp(deps.config, deps, (w) => queued.push(w))
    const body = JSON.stringify({ type: 'event_callback', team_id: 'T1', event_id: 'E', event: { type: 'app_home_opened', user: 'U1' }, pad: 'x'.repeat(70_000) })
    const r = await app.request('/api/slack/events', { method: 'POST', body, headers: { ...signSlackRequest(SIGNING_SECRET, body), 'Content-Type': 'application/json' } })
    expect(r.status).toBe(200)
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff')
    await queued[0]!()
    expect(deps.fake.methods()).toEqual(['users.info', 'views.publish'])
  })

  it('defaultDeps uses memory state without a table and the SQL store with one', async () => {
    const mem = defaultDeps(config())
    expect(await mem.installations.get('T1')).toMatchObject({ botToken: 'xoxb-test' })
    const sql = defaultDeps(config({ ...PAT_ENV, SLACK_STATE_TABLE: 'DB.S.SLACK_STATE' }), new EnvInstallationStore({ botToken: 'xoxb-x' }))
    expect(sql.state).toBeDefined()
    expect(sql.slack('xoxb-x')).toBeDefined()
  })
})
