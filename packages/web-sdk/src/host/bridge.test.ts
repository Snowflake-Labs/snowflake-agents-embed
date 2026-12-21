// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_SOURCE } from '@snowflake-agents/web-sdk/protocol'
import { Bridge, getBridge, setBridge } from './bridge.js'

const ORIGIN = 'https://portal.example'

function setup(opts: { parentOrigin?: string | null; timeoutMs?: number } = {}) {
  let handler: (ev: unknown) => void = () => {}
  const listenOn = {
    addEventListener: (_: string, fn: (ev: unknown) => void) => { handler = fn },
    removeEventListener: vi.fn(),
  } as unknown as Window
  const target = { postMessage: vi.fn() } as unknown as Window
  const bridge = new Bridge({ parentOrigin: opts.parentOrigin === undefined ? ORIGIN : opts.parentOrigin, target, listenOn, timeoutMs: opts.timeoutMs })
  const sent = () => (target.postMessage as ReturnType<typeof vi.fn>).mock.calls
  const deliver = (data: unknown, origin = ORIGIN, source: unknown = target) => handler({ data, origin, source })
  const answer = (i: number, data: unknown, ok = true) => deliver({ src: BRIDGE_SOURCE, v: 1, id: sent()[i][0].id, ok, ...(ok ? { data } : { error: data }) })
  return { bridge, sent, deliver, answer, listenOn }
}

afterEach(() => {
  vi.useRealTimers()
  setBridge(null)
})

describe('Bridge', () => {
  it('sends hello with the nonce to the pinned origin and returns InitData', async () => {
    const { bridge, sent, answer } = setup()
    const p = bridge.handshake('n1')
    const [msg, origin] = sent()[0]
    expect(origin).toBe(ORIGIN)
    expect(msg).toMatchObject({ src: BRIDGE_SOURCE, v: 1, type: 'hello', data: { nonce: 'n1' } })
    answer(0, { allowedActions: [], theme: 'auto', allowMicrophone: false, hasTokenProvider: true })
    await expect(p).resolves.toMatchObject({ hasTokenProvider: true })
  })

  it('ignores messages from another origin, source, tag or major version', async () => {
    vi.useFakeTimers()
    const { bridge, sent, deliver } = setup({ timeoutMs: 1000 })
    const p = bridge.request('getToken')
    p.catch(() => {})
    const id = sent()[0][0].id
    deliver({ src: BRIDGE_SOURCE, v: 1, id, ok: true, data: 1 }, 'https://evil.example')
    deliver({ src: BRIDGE_SOURCE, v: 1, id, ok: true, data: 1 }, ORIGIN, {})
    deliver({ src: 'other', v: 1, id, ok: true, data: 1 })
    deliver({ src: BRIDGE_SOURCE, v: 2, id, ok: true, data: 1 })
    deliver(null)
    await vi.advanceTimersByTimeAsync(1001)
    await expect(p).rejects.toThrow('did not respond')
  })

  it('rejects with the page error as a BridgeRejection', async () => {
    const { bridge, answer } = setup()
    const p = bridge.request('getToken')
    answer(0, 'not signed in', false)
    await expect(p).rejects.toMatchObject({ name: 'BridgeRejection', message: 'not signed in' })
  })

  it('refuses requests without a trusted origin', async () => {
    const { bridge, sent } = setup({ parentOrigin: null })
    expect(bridge.connected).toBe(false)
    await expect(bridge.request('hello')).rejects.toThrow('Not embedded')
    expect(sent()).toHaveLength(0)
  })

  it('drops pushes before the handshake and dispatches them after, without replying', async () => {
    const { bridge, sent, deliver, answer } = setup()
    const pushes: unknown[] = []
    bridge.onPush((type, data) => pushes.push([type, data]))
    deliver({ src: BRIDGE_SOURCE, v: 1, id: 'x', type: 'setTheme', data: 'dark' })
    expect(pushes).toHaveLength(0)
    const p = bridge.handshake('n')
    answer(0, {})
    await p
    deliver({ src: BRIDGE_SOURCE, v: 1, id: 'y', type: 'setTheme', data: 'dark' })
    deliver({ src: BRIDGE_SOURCE, v: 1, id: 'z', type: 'getToken' })
    expect(pushes).toEqual([['setTheme', 'dark']])
    expect(sent()).toHaveLength(1)
  })

  it('notify posts events only after the handshake', async () => {
    const { bridge, sent, answer } = setup()
    bridge.notify({ type: 'error', message: 'x' })
    expect(sent()).toHaveLength(0)
    const p = bridge.handshake('n')
    answer(0, {})
    await p
    bridge.notify({ type: 'threadChange', threadId: '7' })
    expect(sent()[1][0]).toMatchObject({ type: 'event', data: { type: 'threadChange', threadId: '7' } })
  })

  it('dispose rejects pending requests and stops listening', async () => {
    const { bridge, listenOn } = setup()
    const p = bridge.request('getToken')
    bridge.dispose()
    await expect(p).rejects.toThrow('Bridge closed')
    expect(listenOn.removeEventListener).toHaveBeenCalled()
  })

  it('getBridge throws until one is set', () => {
    expect(() => getBridge()).toThrow('not initialised')
    const { bridge } = setup()
    setBridge(bridge)
    expect(getBridge()).toBe(bridge)
  })
})
