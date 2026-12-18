// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { createThread, CortexRunError, ORIGIN_APP, streamAgentRun } from './cortex.js'
import type { FetchLike } from './slack/web-api.js'
import { sse } from './test/helpers.js'

const agent = { database: 'DB', schema: 'S', name: 'A' }
const cred = { token: 't', tokenType: 'OAUTH' as const }

function recorder(res: Response | (() => Promise<Response>)) {
  const seen: { url: string; init: RequestInit }[] = []
  const fetchImpl: FetchLike = async (u, init = {}) => {
    seen.push({ url: String(u), init })
    return typeof res === 'function' ? res() : res
  }
  return { fetchImpl, seen }
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const x of it) out.push(x)
  return out
}

describe('streamAgentRun', () => {
  it('posts the query with thread fields and yields parsed events', async () => {
    const r = recorder(sse([['response.text.delta', { text: 'Hi', content_index: 0 }], ['done', {}]]))
    const ctl = new AbortController()
    const events = await collect(
      streamAgentRun({ account: 'myorg-myacct', agent, cred, query: 'q', threadId: 5, signal: ctl.signal, fetch: r.fetchImpl }),
    )
    expect(events.map((e) => e.kind)).toEqual(['text.delta', 'done'])
    const body = JSON.parse(String(r.seen[0]!.init.body))
    expect(body.thread_id).toBe(5)
    expect(body.parent_message_id).toBe(0)
    expect(body.messages[0].content[0].text).toBe('q')
    expect(r.seen[0]!.init.signal).toBe(ctl.signal)
  })

  it('omits thread fields without a thread and throws on HTTP errors', async () => {
    const r = recorder(sse([['done', {}]]))
    await collect(streamAgentRun({ account: 'a', agent, cred, query: 'q', fetch: r.fetchImpl }))
    expect(JSON.parse(String(r.seen[0]!.init.body)).thread_id).toBeUndefined()
    const bad = recorder(new Response('no', { status: 403 }))
    const e = await collect(streamAgentRun({ account: 'a', agent, cred, query: 'q', fetch: bad.fetchImpl })).catch((x) => x)
    expect(e).toBeInstanceOf(CortexRunError)
    expect(e.status).toBe(403)
  })
})

describe('createThread', () => {
  it('returns the thread id with the origin app', async () => {
    const r = recorder(new Response(JSON.stringify({ thread_id: 77 })))
    expect(await createThread('a', cred, r.fetchImpl)).toBe(77)
    expect(String(r.seen[0]!.init.body)).toContain(ORIGIN_APP)
  })

  it('is best-effort on HTTP errors and throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await createThread('a', cred, recorder(new Response('', { status: 500 })).fetchImpl)).toBeUndefined()
    expect(await createThread('a', cred, recorder(() => Promise.reject(new Error('net'))).fetchImpl)).toBeUndefined()
    expect(await createThread('a', cred, recorder(() => Promise.reject('str')).fetchImpl)).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })
})
