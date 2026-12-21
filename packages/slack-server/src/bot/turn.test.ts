// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FetchLike } from '../slack/web-api.js'
import { SlackApiError } from '../slack/web-api.js'
import { AGENT, answerEvents, caller, cortex, makeDeps, sse } from '../test/helpers.js'
import { AnswerAccumulator, ask, DM_CHAIN, isNotInChannel, runTurn, TIMEOUT_COPY, TURN_TIMEOUT_MS, type TurnInput } from './turn.js'

const cred = { token: 'tok', tokenType: 'OAUTH' as const }

function input(over: Partial<TurnInput> = {}): TurnInput {
  return { caller: caller(), cred, channel: 'C1', threadTs: '1.1', chainKey: '1.1', question: 'Sales?', personal: false, ...over }
}

let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
  vi.useRealTimers()
})

describe('AnswerAccumulator', () => {
  it('joins text per content index and keeps the latest metadata', () => {
    const a = new AnswerAccumulator()
    a.apply({ kind: 'text.delta', text: 'b', contentIndex: 1 })
    a.apply({ kind: 'text.delta', text: 'a', contentIndex: 0 })
    a.apply({ kind: 'text.delta', text: 'a', contentIndex: 0 })
    a.apply({ kind: 'text.delta', text: ' ', contentIndex: 2 })
    expect(a.text()).toBe('aa\n\nb')
    a.apply({ kind: 'text', text: 'A', contentIndex: 0, annotations: [{ index: 1 }] } as never)
    a.apply({ kind: 'annotation', citation: { index: 2 } } as never)
    expect(a.text()).toBe('A\n\nb')
    expect(a.citations).toHaveLength(2)
    a.apply({ kind: 'metadata', threadId: 3, assistantMessageId: 9 } as never)
    a.apply({ kind: 'metadata', messageId: 1, role: 'user' } as never)
    expect([a.threadId, a.parentMessageId]).toEqual([3, 9])
    a.apply({ kind: 'suggested_queries', suggestions: ['s'] })
    a.apply({ kind: 'final', threadId: 4, messageId: 10, suggestions: [] } as never)
    expect([a.threadId, a.parentMessageId, a.suggestions]).toEqual([4, 9, ['s']])
    a.apply({ kind: 'final', suggestions: ['t'] } as never)
    expect(a.suggestions).toEqual(['t'])
    a.apply({ kind: 'chart', spec: { mark: 'bar' } } as never)
    a.apply({ kind: 'table', rowType: [], data: [] } as never)
    a.apply({ kind: 'error', message: 'boom', code: 'X' } as never)
    a.apply({ kind: 'status', label: 'x' } as never)
    a.apply({ kind: 'done' })
    expect([a.charts.length, a.tables.length, a.error?.message, a.done]).toEqual([1, 1, 'boom', true])
  })

  it('takes the parent from final when metadata had none', () => {
    const a = new AnswerAccumulator()
    a.apply({ kind: 'final', messageId: 5 } as never)
    expect(a.parentMessageId).toBe(5)
  })
})

describe('runTurn', () => {
  it('streams into the thread, saves the chain link and uploads charts', async () => {
    let t = 0
    const c = cortex([sse(answerEvents('Hello', [['response.chart', { chart_spec: JSON.stringify({ mark: 'bar', data: { values: [] } }) }]]))])
    const renderChart = vi.fn(async () => ({ png: new Uint8Array([1]), title: 'T' }))
    const deps = makeDeps({ fetch: c.fetchImpl, now: () => (t += 2000), renderChart })
    await runTurn(deps, input())
    expect(deps.fake.methods()).toEqual(['chat.startStream', 'chat.appendStream', 'chat.stopStream'])
    expect(deps.fake.last('chat.appendStream')!.markdown_text).toBe('Hello')
    expect(deps.fake.last('chat.stopStream')!.markdown_text).toBeUndefined()
    expect(c.runs()[0]!.body.thread_id).toBe(7)
    expect(await deps.state.getThread('T1', 'C1', '1.1')).toEqual({ threadId: 7, parentMessageId: 42, agentFqn: AGENT })
    expect(deps.fake.uploads[0]).toMatchObject({ channel: 'C1', threadTs: '1.1', title: 'T' })
  })

  it('reuses a prior chain for the same agent and sends the remainder on stop', async () => {
    const c = cortex([sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl, now: () => 0 })
    await deps.state.setThread('T1', 'C1', '1.1', { threadId: 3, parentMessageId: 8, agentFqn: AGENT.toLowerCase() })
    await runTurn(deps, input())
    expect(c.runs()[0]!.body).toMatchObject({ thread_id: 3, parent_message_id: 8 })
    // The throttle never fired, so the whole text goes on stopStream.
    expect(deps.fake.last('chat.stopStream')!.markdown_text).toBe('The answer')
  })

  it('ignores a prior chain for another agent', async () => {
    const c = cortex([sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl })
    await deps.state.setThread('T1', 'C1', '1.1', { threadId: 3, parentMessageId: 8, agentFqn: 'O.T.HER' })
    await runTurn(deps, input())
    expect(c.runs()[0]!.body).toMatchObject({ thread_id: 7, parent_message_id: 0 })
  })

  it('refuses an agent that does not authorize', async () => {
    const deps = makeDeps()
    await deps.state.setChannelAgent('T1', 'C1', 'not a fqn')
    await runTurn(deps, input())
    expect(deps.fake.methods()).toEqual(['chat.postMessage'])
    expect(String(deps.fake.last('chat.postMessage')!.text)).toContain('is not available')
    await runTurn(deps, input({ threadTs: undefined }))
    expect(deps.fake.last('chat.postMessage')!.thread_ts).toBeUndefined()
  })

  it('sets the assistant status and title on the first pane turn', async () => {
    const c = cortex([sse(answerEvents()), sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl })
    deps.fake.fail['assistant.threads.setTitle'] = 'nope'
    await runTurn(deps, input({ personal: true, assistant: true }))
    expect(deps.fake.methods()).toContain('assistant.threads.setTitle')
    deps.fake.calls = []
    await runTurn(deps, input({ personal: true, assistant: true }))
    expect(deps.fake.methods()).toContain('assistant.threads.setStatus')
    expect(deps.fake.methods()).not.toContain('assistant.threads.setTitle')
  })

  it('falls back to post + update without a stream', async () => {
    let t = 0
    const c = cortex([sse(answerEvents())], null)
    const deps = makeDeps({ fetch: c.fetchImpl, now: () => (t += 2000) })
    deps.fake.fail['chat.startStream'] = 'unknown_method'
    await runTurn(deps, input())
    expect(deps.fake.methods()).toEqual(['chat.startStream', 'chat.postMessage', 'chat.update', 'chat.update'])
    expect(c.runs()[0]!.body.thread_id).toBeUndefined()
    // No thread id: no chain link.
    expect(await deps.state.getThread('T1', 'C1', '1.1')).toBeUndefined()
  })

  it('top-level DM uses the update writer and reposts when the final update fails', async () => {
    const c = cortex([sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl, now: () => 0 })
    deps.fake.fail['chat.update'] = 'msg_too_long'
    await runTurn(deps, input({ channel: 'D1', threadTs: undefined, chainKey: DM_CHAIN, personal: true }))
    expect(deps.fake.methods()).toEqual(['chat.postMessage', 'chat.update', 'chat.postMessage'])
    expect(deps.fake.last('chat.postMessage')!.blocks).toBeDefined()
    expect(await deps.state.getThread('T1', 'D1', DM_CHAIN)).toMatchObject({ threadId: 7 })
  })

  it('reposts the whole answer when the stream breaks', async () => {
    let t = 0
    const c = cortex([sse([['response.text.delta', { text: 'a' }], ['response.text.delta', { text: 'b' }], ...answerEvents('c')])])
    const deps = makeDeps({ fetch: c.fetchImpl, now: () => (t += 2000) })
    deps.fake.fail['chat.appendStream'] = 'invalid'
    await runTurn(deps, input())
    expect(deps.fake.methods().filter((m) => m === 'chat.appendStream')).toHaveLength(1)
    expect(deps.fake.last('chat.stopStream')!.markdown_text).toBeUndefined()
    expect(deps.fake.methods().at(-1)).toBe('chat.postMessage')
  })

  it('reposts when stopStream fails', async () => {
    const c = cortex([sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl, now: () => 0 })
    deps.fake.fail['chat.stopStream'] = 'invalid'
    await runTurn(deps, input())
    expect(deps.fake.methods().at(-1)).toBe('chat.postMessage')
  })

  it('retries a stale chain once on a fresh thread', async () => {
    const c = cortex([new Response('', { status: 400 }), sse(answerEvents())])
    const deps = makeDeps({ fetch: c.fetchImpl })
    await deps.state.setThread('T1', 'C1', '1.1', { threadId: 3, parentMessageId: 8 })
    await runTurn(deps, input())
    expect(c.runs().map((r) => r.body.thread_id)).toEqual([3, 7])
    expect(c.runs()[1]!.body.parent_message_id).toBe(0)
  })

  it('reports access denial and other failures', async () => {
    const denied = makeDeps({ fetch: cortex([new Response('', { status: 403 })]).fetchImpl })
    await runTurn(denied, input())
    expect(String(denied.fake.last('chat.stopStream')!.markdown_text)).toContain("don't have access")

    const broken = makeDeps({ fetch: cortex([new Response('', { status: 400 })]).fetchImpl })
    broken.fake.fail['chat.stopStream'] = 'invalid'
    await runTurn(broken, input())
    expect(String(broken.fake.last('chat.postMessage')!.text)).toMatch(/Something went wrong \(?.*ref /)
  })

  it('reports an empty answer with the agent request id', async () => {
    const deps = makeDeps({ fetch: cortex([sse([['error', { code: 'E', message: 'bad', request_id: 'req-1' }], ['done', {}]])]).fetchImpl })
    deps.fake.fail['chat.startStream'] = 'x'
    await runTurn(deps, input())
    expect(String(deps.fake.last('chat.update')!.text)).toContain('ref ')
    const plain = makeDeps({ fetch: cortex([sse([['done', {}]])]).fetchImpl })
    await runTurn(plain, input())
    expect(String(plain.fake.last('chat.stopStream')!.markdown_text)).toContain('Something went wrong')
  })

  it('times out with the timeout copy', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const hang = () =>
      new Promise<Response>((_, reject) => {
        // Rejects when the turn aborts the run.
        hangSignal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    let hangSignal!: AbortSignal
    const fetchImpl: FetchLike = async (u, init) => {
      if (String(u).endsWith('/threads')) return new Response(JSON.stringify({ thread_id: 7 }))
      hangSignal = init!.signal as AbortSignal
      return hang()
    }
    const deps = makeDeps({ fetch: fetchImpl })
    const p = runTurn(deps, input())
    await vi.advanceTimersByTimeAsync(TURN_TIMEOUT_MS + 1)
    await p
    expect(deps.fake.last('chat.stopStream')!.markdown_text).toBe(`\n\n${TIMEOUT_COPY}`)
  })

  it('skips charts that do not render and tolerates a failed link save', async () => {
    const c = cortex([sse(answerEvents('x', [['response.chart', { chart_spec: { mark: 'bar', data: { values: [] } } }]]))])
    const deps = makeDeps({ fetch: c.fetchImpl })
    deps.state.setThread = async () => {
      throw new Error('sql down')
    }
    await runTurn(deps, input())
    expect(deps.fake.uploads).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('save thread link'))
  })
})

describe('ask', () => {
  it('posts an "asked" root in a channel and answers in its thread', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents())]).fetchImpl })
    await ask(deps, caller(), cred, { channel: 'C1', question: 'a<b' })
    const root = deps.fake.calls[0]!
    expect(root.args.text).toBe('<@U1> asked: a&lt;b')
    expect(deps.fake.last('chat.startStream')!.thread_ts).toMatch(/^1700000000\./)
  })

  it('continues the DM chain or an existing thread', async () => {
    const deps = makeDeps({ fetch: cortex([sse(answerEvents()), sse(answerEvents())]).fetchImpl })
    await ask(deps, caller(), cred, { channel: 'D1', question: 'q' })
    expect(await deps.state.getThread('T1', 'D1', DM_CHAIN)).toBeDefined()
    await ask(deps, caller(), cred, { channel: 'D1', question: 'q', threadTs: '5.5' })
    expect(deps.fake.methods()).toContain('assistant.threads.setStatus')
  })

  it('isNotInChannel', () => {
    expect(isNotInChannel(new SlackApiError('m', 'not_in_channel'))).toBe(true)
    expect(isNotInChannel(new SlackApiError('m', 'channel_not_found'))).toBe(true)
    expect(isNotInChannel(new SlackApiError('m', 'ratelimited'))).toBe(false)
    expect(isNotInChannel(new Error('x'))).toBe(false)
  })
})
