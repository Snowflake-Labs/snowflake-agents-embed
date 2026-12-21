import { afterEach, describe, expect, it, vi } from 'vitest'
import { listenForOAuthCode, OAUTH_COMPLETE_MESSAGE, pollOAuthPopup, type OAuthEstablished } from './oauthPopup'

const CODE = 'c'.repeat(43)
const popup = {} as Window

function post(data: unknown, origin = window.location.origin, source: unknown = popup): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window }))
}

const message = (code = CODE) => ({ type: OAUTH_COMPLETE_MESSAGE, code })

describe('listenForOAuthCode', () => {
  it('accepts the code only from the popup it opened, on the expected origin', () => {
    const onCode = vi.fn()
    const stop = listenForOAuthCode(popup, onCode)
    post(message(), 'https://evil.example')
    post(message(), window.location.origin, {} as Window)
    post(message(), window.location.origin, null)
    post({ type: 'other', code: CODE })
    post({ type: OAUTH_COMPLETE_MESSAGE, code: 'short' })
    post(null)
    expect(onCode).not.toHaveBeenCalled()
    post(message())
    expect(onCode).toHaveBeenCalledWith(CODE)
    stop()
    post(message())
    expect(onCode).toHaveBeenCalledTimes(1)
  })

  it('honours an explicit origin', () => {
    const onCode = vi.fn()
    const stop = listenForOAuthCode(popup, onCode, 'https://edge.example')
    post(message())
    expect(onCode).not.toHaveBeenCalled()
    post(message(), 'https://edge.example')
    expect(onCode).toHaveBeenCalledWith(CODE)
    stop()
  })
})

describe('pollOAuthPopup', () => {
  afterEach(() => vi.useRealTimers())

  function setup(answer: (code: string | undefined) => OAuthEstablished<string>) {
    vi.useFakeTimers()
    const establish = vi.fn(async (code: string | undefined) => answer(code))
    const onDone = vi.fn()
    const onExpired = vi.fn()
    const stop = pollOAuthPopup({ popup, establish, onDone, onExpired, pollMs: 1000, timeoutMs: 10_000 })
    return { establish, onDone, onExpired, stop }
  }

  it('polls without a code, then at once with the code from the popup, and finishes once', async () => {
    const { establish, onDone } = setup((code) => (code ? { status: 'done', result: 'session' } : { status: 'pending' }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(establish).toHaveBeenLastCalledWith(undefined)
    post(message())
    await vi.advanceTimersByTimeAsync(0)
    expect(establish).toHaveBeenLastCalledWith(CODE)
    expect(onDone).toHaveBeenCalledWith('session')
    post(message('d'.repeat(43)))
    await vi.advanceTimersByTimeAsync(5000)
    expect(establish).toHaveBeenCalledTimes(2)
  })

  it('ignores a code posted by a window other than the popup', async () => {
    const { establish, onDone, stop } = setup((code) => (code ? { status: 'done', result: 'session' } : { status: 'pending' }))
    post(message(), 'https://evil.example')
    post(message(), window.location.origin, {} as Window)
    await vi.advanceTimersByTimeAsync(3000)
    expect(establish.mock.calls.every(([code]) => code === undefined)).toBe(true)
    expect(onDone).not.toHaveBeenCalled()
    stop()
  })

  it('expires when the broker refuses the sid or the deadline passes', async () => {
    const dead = setup(() => ({ status: 'dead' }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(dead.onExpired).toHaveBeenCalledTimes(1)
    vi.useRealTimers()

    const slow = setup(() => ({ status: 'pending' }))
    await vi.advanceTimersByTimeAsync(12_000)
    expect(slow.onExpired).toHaveBeenCalledTimes(1)
    expect(slow.onDone).not.toHaveBeenCalled()
  })

  it('stop() cancels polling', async () => {
    const { establish, stop } = setup(() => ({ status: 'pending' }))
    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect(establish).not.toHaveBeenCalled()
  })
})
