import { describe, expect, it } from 'vitest'
import { BodyTooLargeError, capBody, payloadTooLarge, readJsonCapped, readTextCapped } from './body-limit'

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://x.test/', { method: 'POST', body, headers })

describe('readTextCapped', () => {
  it('reads a body under the cap', async () => {
    expect(await readTextCapped(post('hello'), 10)).toBe('hello')
  })

  it('rejects a body over the cap without trusting Content-Length', async () => {
    await expect(readTextCapped(post('x'.repeat(50), { 'Content-Length': '1' }), 10)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    )
  })

  it('rejects early on a large declared Content-Length', async () => {
    await expect(readTextCapped(post('x', { 'Content-Length': '999' }), 10)).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})

describe('readJsonCapped', () => {
  it('returns null for invalid JSON', async () => {
    expect(await readJsonCapped(post('{nope'), 100)).toBeNull()
  })

  it('parses valid JSON', async () => {
    expect(await readJsonCapped(post('{"a":1}'), 100)).toEqual({ a: 1 })
  })
})

describe('capBody', () => {
  const chunked = (size: number) =>
    new Request('https://x.test/', {
      method: 'POST',
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('x'.repeat(size)))
          c.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)

  it('refuses a declared Content-Length over the cap', () => {
    expect(capBody(post('x'.repeat(20), { 'Content-Length': '20' }), 10)).toBeNull()
    expect(capBody(post('x', { 'Content-Length': 'abc' }), 10)).toBeNull()
  })

  it('passes a declared body under the cap through untouched', async () => {
    const original = post('hello', { 'Content-Length': '5' })
    const capped = capBody(original, 10)!
    expect(capped.request).toBe(original)
    expect(await capped.request.text()).toBe('hello')
    expect(capped.exceeded()).toBe(false)
  })

  it('meters a body without a length and flags one over the cap', async () => {
    const under = capBody(chunked(5), 10)!
    expect(await under.request.text()).toBe('xxxxx')
    expect(under.exceeded()).toBe(false)

    const over = capBody(chunked(50), 10)!
    await expect(over.request.text()).rejects.toBeDefined()
    expect(over.exceeded()).toBe(true)
  })

  it('answers 413 with Connection: close', async () => {
    const res = payloadTooLarge()
    expect(res.status).toBe(413)
    expect(res.headers.get('Connection')).toBe('close')
    expect(await res.json()).toEqual({ error: 'Payload too large' })
  })
})
