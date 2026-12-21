// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type EmbedHandle, type MountOptions } from './mount.js'
import { EDGE, fakeFrame, type FakeFrame } from './testkit.js'

let host: HTMLDivElement
let handle: EmbedHandle | undefined

beforeEach(() => {
  host = document.createElement('div')
  host.id = 'chat'
  document.body.appendChild(host)
})

afterEach(() => {
  handle?.destroy()
  handle = undefined
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup(opts: Partial<MountOptions> = {}): FakeFrame {
  handle = mount(host, { edgeUrl: EDGE, ...opts })
  return fakeFrame(handle.iframe)
}

describe('mount', () => {
  it('builds a sandboxed iframe pointed at /embed/ with the parent origin and a nonce', () => {
    const f = setup()
    const url = new URL(f.iframe.src)
    expect(url.origin).toBe(EDGE)
    expect(url.pathname).toBe('/embed/')
    expect(url.searchParams.get('po')).toBe(location.origin)
    expect(f.nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(f.iframe.getAttribute('sandbox')).toContain('allow-scripts')
    expect(f.iframe.getAttribute('sandbox')).not.toContain('allow-top-navigation')
    expect(f.iframe.getAttribute('allow')).toBe('clipboard-write')
    expect(f.iframe.getAttribute('referrerpolicy')).toBe('strict-origin')
    expect(host.contains(f.iframe)).toBe(true)
  })

  it('grants the microphone to the edge origin only when asked', () => {
    const f = setup({ allowMicrophone: true })
    expect(f.iframe.getAttribute('allow')).toBe(`clipboard-write; microphone ${EDGE}`)
  })

  it('accepts a selector and rejects bad input', () => {
    handle = mount('#chat', { edgeUrl: `${EDGE}/` })
    expect(host.querySelector('iframe')).not.toBeNull()
    expect(() => mount('#missing', { edgeUrl: EDGE })).toThrow(/no element/)
    expect(() => mount(host, { edgeUrl: 'http://edge.example.com' })).toThrow(/https/)
    expect(() => mount(host, { edgeUrl: EDGE, theme: 'neon' as never })).toThrow(/theme/)
    expect(() => mount(host, { edgeUrl: EDGE, context: { a: Number.NaN } })).toThrow(/finite/)
  })

  it('answers hello with init data and resolves ready', async () => {
    const onReady = vi.fn()
    const f = setup({ agent: 'DB.S.A', allowedActions: ['setFilter', 'bogus'], theme: 'dark', context: { region: 'West' }, getToken: () => 't' })
    handle!.on('ready', onReady)
    const r = await f.hello()
    expect(r.ok).toBe(true)
    expect(r.data).toEqual({
      agent: 'DB.S.A',
      allowedActions: ['setFilter'],
      theme: 'dark',
      context: { region: 'West' },
      allowMicrophone: false,
      hasTokenProvider: true,
    })
    await handle!.ready
    expect(onReady).toHaveBeenCalledWith({ agent: 'DB.S.A' })
    // A reload of the iframe says hello again; ready fires once.
    await f.hello()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('ignores messages from another origin, another window, a wrong nonce or an unknown version', async () => {
    const f = setup()
    f.send('hello', { nonce: f.nonce }, { origin: 'https://evil.example.com' })
    f.send('hello', { nonce: f.nonce }, { source: window })
    f.send('hello', { nonce: '0'.repeat(32) })
    window.dispatchEvent(new MessageEvent('message', { data: { src: 'snowflake-agents', v: 2, id: 'x', type: 'hello', data: { nonce: f.nonce } }, origin: EDGE, source: f.iframe.contentWindow }))
    window.dispatchEvent(new MessageEvent('message', { data: 'junk', origin: EDGE, source: f.iframe.contentWindow }))
    await new Promise((r) => setTimeout(r, 10))
    expect(f.posted).toEqual([])
  })

  it('ignores requests before the handshake', async () => {
    const f = setup({ getToken: () => 't' })
    f.send('getToken')
    await new Promise((r) => setTimeout(r, 10))
    expect(f.posted).toEqual([])
  })

  it('times out the handshake', async () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    handle = mount(host, { edgeUrl: EDGE, handshakeTimeoutMs: 1000 })
    handle.on('error', onError)
    vi.advanceTimersByTime(1001)
    await expect(handle.ready).rejects.toThrow(/did not load/)
    expect(onError).toHaveBeenCalledWith({ message: expect.stringContaining('ALLOWED_EMBED_ORIGINS') })
  })

  describe('getToken', () => {
    it('returns a string or TokenData from the provider', async () => {
      const f = setup({ getToken: async () => ({ token: 'jwt', expiresIn: 300 }) })
      await f.hello()
      expect((await f.ask('getToken')).data).toEqual({ token: 'jwt', expiresIn: 300 })
    })

    it('wraps a bare string', async () => {
      const f = setup({ getToken: () => 'jwt' })
      await f.hello()
      expect((await f.ask('getToken')).data).toEqual({ token: 'jwt' })
    })

    it('rejects when there is no provider, no token, or the provider throws', async () => {
      let f = setup()
      await f.hello()
      expect(await f.ask('getToken')).toMatchObject({ ok: false, error: expect.stringContaining('getToken') })
      handle!.destroy()
      f = setup({ getToken: () => '' })
      await f.hello()
      expect(await f.ask('getToken')).toMatchObject({ ok: false, error: 'getToken returned no token.' })
      handle!.destroy()
      f = setup({ getToken: () => Promise.reject(new Error('signed out')) })
      await f.hello()
      expect(await f.ask('getToken')).toMatchObject({ ok: false, error: 'signed out' })
    })
  })

  describe('actions', () => {
    it('runs an allowed action once per message and emits it', async () => {
      const onAction = vi.fn(() => ({ ok: true, message: 'Filtered.' }))
      const seen = vi.fn()
      const f = setup({ allowedActions: ['setFilter'], onAction })
      handle!.on('action', seen)
      await f.hello()
      const action = { kind: 'setFilter', field: 'REGION', op: 'eq', value: 'West' }
      expect((await f.ask('action', { action, messageId: 'm1' })).data).toEqual({ ok: true, message: 'Filtered.' })
      expect(onAction).toHaveBeenCalledWith(action, { messageId: 'm1' })
      expect(seen).toHaveBeenCalledWith({ action, result: { ok: true, message: 'Filtered.' } })
      expect((await f.ask('action', { action, messageId: 'm1' })).data).toEqual({ ok: false, message: 'Already applied.' })
      expect(onAction).toHaveBeenCalledTimes(1)
    })

    it('refuses unknown and unallowed kinds without calling the handler', async () => {
      const onAction = vi.fn()
      const f = setup({ allowedActions: ['setFilter'], onAction })
      await f.hello()
      expect((await f.ask('action', { action: { kind: 'eval' } })).data).toMatchObject({ ok: false, message: expect.stringContaining('unknown') })
      expect((await f.ask('action', { action: { kind: 'navigate', path: '/x' } })).data).toMatchObject({ ok: false, message: expect.stringContaining('navigate') })
      expect((await f.ask('action', undefined)).data).toMatchObject({ ok: false })
      expect(onAction).not.toHaveBeenCalled()
    })

    it('reports a missing handler, a thrown handler and a void handler', async () => {
      let f = setup({ allowedActions: ['openUrl'] })
      await f.hello()
      expect((await f.ask('action', { action: { kind: 'openUrl', url: 'https://x' } })).data).toMatchObject({ ok: false, message: expect.stringContaining('no action handler') })
      handle!.destroy()
      f = setup({ allowedActions: ['openUrl'], onAction: () => { throw new Error('nope') } })
      await f.hello()
      expect((await f.ask('action', { action: { kind: 'openUrl', url: 'https://x' } })).data).toEqual({ ok: false, message: 'nope' })
      handle!.destroy()
      f = setup({ allowedActions: ['openUrl'], onAction: () => undefined })
      await f.hello()
      expect((await f.ask('action', { action: { kind: 'openUrl', url: 'https://x' } })).data).toEqual({ ok: true })
    })

    it('caps the result message', async () => {
      const f = setup({ allowedActions: ['custom:x'], onAction: () => ({ ok: true, message: 'm'.repeat(900) }) })
      await f.hello()
      const r = (await f.ask<{ message: string }>('action', { action: { kind: 'custom:x' } })).data
      expect(r?.message).toHaveLength(500)
    })
  })

  it('re-emits iframe events', async () => {
    const f = setup({ agent: 'DB.S.A' })
    const ev = { thread: vi.fn(), agent: vi.fn(), auth: vi.fn(), err: vi.fn() }
    handle!.on('threadChange', ev.thread)
    handle!.on('agentChange', ev.agent)
    handle!.on('authError', ev.auth)
    const off = handle!.on('error', ev.err)
    await f.hello()
    await f.ask('event', { type: 'threadChange', threadId: 't1' })
    await f.ask('event', { type: 'threadChange' })
    await f.ask('event', { type: 'agentChange', agent: 'DB.S.B' })
    await f.ask('event', { type: 'authError', message: 'expired', status: 401 })
    await f.ask('event', { type: 'error', message: 'boom' })
    off()
    await f.ask('event', { type: 'error', message: 'again' })
    await f.ask('event', 'junk')
    expect(ev.thread.mock.calls).toEqual([[{ threadId: 't1' }], [{ threadId: null }]])
    expect(ev.agent).toHaveBeenCalledWith({ agent: 'DB.S.B' })
    expect(ev.auth).toHaveBeenCalledWith({ message: 'expired', status: 401 })
    expect(ev.err).toHaveBeenCalledTimes(1)
    // The agent the iframe switched to is what a reloaded iframe gets back.
    expect((await f.hello()).data).toMatchObject({ agent: 'DB.S.B' })
  })

  it('isolates a throwing listener', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = setup()
    const after = vi.fn()
    handle!.on('ready', () => { throw new Error('bad listener') })
    handle!.on('ready', after)
    await f.hello()
    expect(after).toHaveBeenCalled()
    expect(err).toHaveBeenCalled()
  })

  it('rejects unsupported request types', async () => {
    const f = setup()
    await f.hello()
    expect(await f.ask('setTheme', 'dark')).toMatchObject({ ok: false, error: expect.stringContaining('Unsupported') })
  })

  it('pushes updates only after the handshake, to the edge origin', async () => {
    const f = setup()
    handle!.setTheme('dark')
    expect(f.posted).toEqual([])
    await f.hello()
    const spy = f.postMessage
    handle!.setContext({ region: 'East' })
    handle!.setContext(null)
    handle!.setTheme('light')
    handle!.setAgent('DB.S.C')
    handle!.newThread()
    const pushes = f.posted.slice(1).map((m) => [m.type, m.data])
    expect(pushes).toEqual([
      ['setContext', { region: 'East' }],
      ['setContext', null],
      ['setTheme', 'light'],
      ['setAgent', 'DB.S.C'],
      ['newThread', undefined],
    ])
    for (const call of spy.mock.calls) expect(call[1]).toBe(EDGE)
    expect(() => handle!.setTheme('neon' as never)).toThrow(/theme/)
    expect(() => handle!.setContext({ f: (() => 1) as never })).toThrow(/JSON/)
    expect((await f.hello()).data).toMatchObject({ agent: 'DB.S.C', theme: 'light' })
  })

  it('destroy removes the iframe, rejects a pending ready and stops listening', async () => {
    const f = setup()
    handle!.destroy()
    await expect(handle!.ready).rejects.toThrow(/destroyed/)
    expect(host.querySelector('iframe')).toBeNull()
    f.send('hello', { nonce: f.nonce })
    await new Promise((r) => setTimeout(r, 10))
    expect(f.posted).toEqual([])
    handle!.destroy()
  })
})
