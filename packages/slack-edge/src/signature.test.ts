import { describe, expect, it } from 'vitest'
import { MAX_SKEW_S, readBytesCapped, slackSignature, verifySlackSignature } from './signature'
import { BodyTooLargeError } from '@snowflake-agents-embed/edge-core/body-limit'

const secret = 'signing-secret'
const now = 1_800_000_000
const body = new TextEncoder().encode('{"type":"event_callback"}')

async function headers(ts: string | number = now, b = body, s = secret) {
  return new Headers({ 'X-Slack-Request-Timestamp': String(ts), 'X-Slack-Signature': await slackSignature(s, String(ts), b) })
}

describe('verifySlackSignature', () => {
  it('accepts a valid signature within the skew window', async () => {
    expect(await verifySlackSignature(await headers(), body, secret, now)).toBe(true)
    expect(await verifySlackSignature(await headers(now - MAX_SKEW_S), body, secret, now)).toBe(true)
  })

  it('rejects a stale or future timestamp', async () => {
    expect(await verifySlackSignature(await headers(now - MAX_SKEW_S - 1), body, secret, now)).toBe(false)
    expect(await verifySlackSignature(await headers(now + MAX_SKEW_S + 1), body, secret, now)).toBe(false)
  })

  it('rejects a tampered body, a wrong secret and a malformed header', async () => {
    const h = await headers()
    expect(await verifySlackSignature(h, new TextEncoder().encode('{"type":"x"}'), secret, now)).toBe(false)
    expect(await verifySlackSignature(await headers(now, body, 'other'), body, secret, now)).toBe(false)
    const bad = new Headers(h)
    bad.set('X-Slack-Request-Timestamp', '12ab')
    expect(await verifySlackSignature(bad, body, secret, now)).toBe(false)
    const noPrefix = new Headers(h)
    noPrefix.set('X-Slack-Signature', (h.get('X-Slack-Signature') as string).slice(3))
    expect(await verifySlackSignature(noPrefix, body, secret, now)).toBe(false)
    const short = new Headers(h)
    short.set('X-Slack-Signature', 'v0=ab')
    expect(await verifySlackSignature(short, body, secret, now)).toBe(false)
    expect(await verifySlackSignature(new Headers(), body, secret, now)).toBe(false)
  })
})

describe('readBytesCapped', () => {
  it('returns the exact bytes, and empty for no body', async () => {
    const bytes = new Uint8Array([0, 255, 10, 200])
    const got = await readBytesCapped(new Request('https://e.example', { method: 'POST', body: bytes }), 10)
    expect(Array.from(got)).toEqual([0, 255, 10, 200])
    expect((await readBytesCapped(new Request('https://e.example'), 10)).length).toBe(0)
  })

  it('throws BodyTooLargeError past the cap, across chunks', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(6))
        c.enqueue(new Uint8Array(6))
        c.close()
      },
    })
    const req = new Request('https://e.example', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
    await expect(readBytesCapped(req, 10)).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})
