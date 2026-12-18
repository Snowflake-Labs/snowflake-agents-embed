import { describe, it, expect, vi, afterEach } from 'vitest'
import { Bridge, BRIDGE_SOURCE } from './bridge.js'

const ORIGIN = 'https://acme.lightning.force.com'

function setup(opts: { parentOrigin?: string | null; timeoutMs?: number } = {}) {
  let handler: (ev: unknown) => void = () => {}
  const listenOn = {
    addEventListener: (_: string, fn: (ev: unknown) => void) => { handler = fn },
    removeEventListener: vi.fn(),
  } as unknown as Window
  const target = { postMessage: vi.fn() } as unknown as Window
  const bridge = new Bridge({ parentOrigin: opts.parentOrigin === undefined ? ORIGIN : opts.parentOrigin, target, listenOn, timeoutMs: opts.timeoutMs })
  const sent = () => (target.postMessage as ReturnType<typeof vi.fn>).mock.calls
  const reply = (data: unknown, origin = ORIGIN, source: unknown = target) => handler({ data, origin, source })
  return { bridge, target, sent, reply, listenOn }
}

afterEach(() => vi.useRealTimers())

describe('Bridge', () => {
  it('posts only to the pinned origin and resolves on a matching reply', async () => {
    const { bridge, sent, reply } = setup()
    const p = bridge.request<{ x: number }>({ type: 'init' })
    const [msg, origin] = sent()[0]
    expect(origin).toBe(ORIGIN)
    expect(msg).toMatchObject({ src: BRIDGE_SOURCE, v: 1, type: 'init' })
    reply({ src: BRIDGE_SOURCE, id: msg.id, ok: true, data: { x: 1 } })
    await expect(p).resolves.toEqual({ x: 1 })
  })

  it('ignores replies from another origin, source, or sender tag', async () => {
    vi.useFakeTimers()
    const { bridge, sent, reply } = setup({ timeoutMs: 1000 })
    const p = bridge.request({ type: 'getJwt' })
    p.catch(() => {})
    const id = sent()[0][0].id
    reply({ src: BRIDGE_SOURCE, id, ok: true, data: 1 }, 'https://evil.com')
    reply({ src: BRIDGE_SOURCE, id, ok: true, data: 1 }, ORIGIN, {})
    reply({ src: 'other', id, ok: true, data: 1 })
    reply(null)
    await vi.advanceTimersByTimeAsync(1001)
    await expect(p).rejects.toThrow('did not respond')
  })

  it('rejects with the parent error', async () => {
    const { bridge, sent, reply } = setup()
    const p = bridge.request({ type: 'getJwt' })
    reply({ src: BRIDGE_SOURCE, id: sent()[0][0].id, ok: false, error: 'no federation id' })
    await expect(p).rejects.toThrow('no federation id')
  })

  it('is disconnected and refuses requests without a trusted origin', async () => {
    const { bridge, sent } = setup({ parentOrigin: null })
    expect(bridge.connected).toBe(false)
    await expect(bridge.request({ type: 'init' })).rejects.toThrow('Not running inside Salesforce')
    expect(sent()).toHaveLength(0)
  })

  it('dispose rejects pending requests', async () => {
    const { bridge, listenOn } = setup()
    const p = bridge.request({ type: 'init' })
    bridge.dispose()
    await expect(p).rejects.toThrow('Bridge closed')
    expect(listenOn.removeEventListener).toHaveBeenCalled()
  })
})
