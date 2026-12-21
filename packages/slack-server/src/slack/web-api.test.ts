// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { createSlackClient, isSlackHookUrl, SlackApiError, slackErrorCode, type FetchLike } from './web-api.js'

type Seen = { url: string; init: RequestInit }

function fakeFetch(responses: (Response | ((s: Seen) => Response))[]) {
  const seen: Seen[] = []
  const fn: FetchLike = async (input, init = {}) => {
    const s = { url: String(input), init }
    seen.push(s)
    const r = responses.shift()
    if (!r) throw new Error('no response queued')
    return typeof r === 'function' ? r(s) : r
  }
  return { fn, seen }
}

const json = (d: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json', ...headers } })

describe('call', () => {
  it('form-encodes args with the bearer token and returns the body', async () => {
    const f = fakeFetch([json({ ok: true, ts: '1' })])
    const c = createSlackClient({ token: 'xoxb-1', fetch: f.fn })
    const r = await c.call('chat.postMessage', { channel: 'C1', blocks: [{ type: 'divider' }], skip: undefined, nil: null })
    expect(r).toEqual({ ok: true, ts: '1' })
    expect(f.seen[0]!.url).toBe('https://slack.com/api/chat.postMessage')
    expect((f.seen[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer xoxb-1')
    const body = new URLSearchParams(String(f.seen[0]!.init.body))
    expect(body.get('channel')).toBe('C1')
    expect(JSON.parse(body.get('blocks')!)).toEqual([{ type: 'divider' }])
    expect(body.has('skip')).toBe(false)
    expect(body.has('nil')).toBe(false)
  })

  it('overrides the token per call', async () => {
    const f = fakeFetch([json({ ok: true })])
    await createSlackClient({ token: 'a', fetch: f.fn }).call('auth.test', {}, 'b')
    expect((f.seen[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer b')
  })

  it('throws SlackApiError for ok:false and non-JSON', async () => {
    const f = fakeFetch([json({ ok: false, error: 'not_in_channel' }), new Response('oops', { status: 502 }), json({ ok: false }, 500)])
    const c = createSlackClient({ token: 't', fetch: f.fn })
    const e = await c.call('chat.postMessage').catch((x) => x)
    expect(e).toBeInstanceOf(SlackApiError)
    expect(slackErrorCode(e)).toBe('not_in_channel')
    await expect(c.call('x')).rejects.toMatchObject({ code: 'http_502' })
    await expect(c.call('x')).rejects.toMatchObject({ code: 'http_500' })
    expect(slackErrorCode(new Error('x'))).toBeUndefined()
  })

  it('retries 429 twice honouring a clamped Retry-After', async () => {
    const sleep = vi.fn(async () => {})
    const f = fakeFetch([json({}, 429, { 'Retry-After': '99' }), json({}, 429), json({ ok: true })])
    await createSlackClient({ token: 't', fetch: f.fn, sleep }).call('x')
    expect(sleep.mock.calls).toEqual([[30_000], [1000]])
    const g = fakeFetch([json({}, 429), json({}, 429), json({ ok: false, error: 'ratelimited' }, 429)])
    await expect(createSlackClient({ token: 't', fetch: g.fn, sleep }).call('x')).rejects.toMatchObject({ code: 'ratelimited' })
  })
})

describe('respond', () => {
  it('posts JSON only to hooks.slack.com', async () => {
    const f = fakeFetch([new Response(null, { status: 200 }), new Response(null, { status: 404 })])
    const c = createSlackClient({ token: 't', fetch: f.fn })
    await c.respond('https://hooks.slack.com/actions/1', { text: 'hi' })
    expect(JSON.parse(String(f.seen[0]!.init.body))).toEqual({ text: 'hi' })
    await expect(c.respond('https://hooks.slack.com/x', {})).rejects.toMatchObject({ code: 'http_404' })
    await expect(c.respond('https://evil.example.com/x', {})).rejects.toMatchObject({ code: 'invalid_response_url' })
  })

  it('isSlackHookUrl', () => {
    expect(isSlackHookUrl('https://hooks.slack.com/a')).toBe(true)
    expect(isSlackHookUrl('http://hooks.slack.com/a')).toBe(false)
    expect(isSlackHookUrl('https://u:p@hooks.slack.com/a')).toBe(false)
    expect(isSlackHookUrl('https://hooks.slack.com:444/a')).toBe(false)
    expect(isSlackHookUrl('nope')).toBe(false)
  })
})

describe('uploadFile', () => {
  const bytes = new Uint8Array([1, 2, 3])

  it('reserves, uploads and completes', async () => {
    const f = fakeFetch([
      json({ ok: true, upload_url: 'https://files.slack.com/up/1', file_id: 'F1' }),
      new Response(null, { status: 200 }),
      json({ ok: true }),
    ])
    const id = await createSlackClient({ token: 't', fetch: f.fn }).uploadFile({ channel: 'C1', threadTs: '1.2', filename: 'c.png', altText: 'alt', bytes })
    expect(id).toBe('F1')
    const reserve = new URLSearchParams(String(f.seen[0]!.init.body))
    expect(reserve.get('length')).toBe('3')
    expect(reserve.get('alt_txt')).toBe('alt')
    expect(f.seen[1]!.url).toBe('https://files.slack.com/up/1')
    const done = new URLSearchParams(String(f.seen[2]!.init.body))
    expect(JSON.parse(done.get('files')!)).toEqual([{ id: 'F1', title: 'c.png' }])
    expect(done.get('thread_ts')).toBe('1.2')
  })

  it('refuses a non-Slack upload URL and a failed upload', async () => {
    const bad = fakeFetch([json({ ok: true, upload_url: 'https://evil.example.com/', file_id: 'F1' })])
    await expect(createSlackClient({ token: 't', fetch: bad.fn }).uploadFile({ channel: 'C', filename: 'f', bytes })).rejects.toMatchObject({
      code: 'invalid_upload_url',
    })
    const junk = fakeFetch([json({ ok: true, upload_url: '::', file_id: 'F1' })])
    await expect(createSlackClient({ token: 't', fetch: junk.fn }).uploadFile({ channel: 'C', filename: 'f', bytes })).rejects.toThrow()
    const fail = fakeFetch([json({ ok: true, upload_url: 'https://files.slack.com/u', file_id: 'F1' }), new Response(null, { status: 500 })])
    await expect(createSlackClient({ token: 't', fetch: fail.fn }).uploadFile({ channel: 'C', filename: 'f', title: 'T', bytes })).rejects.toMatchObject({
      code: 'http_500',
    })
  })
})
