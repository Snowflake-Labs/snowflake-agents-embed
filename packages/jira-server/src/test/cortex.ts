import type { FetchLike } from '../cortex.js'

/** An SSE response body in the Cortex wire format. */
export function sse(events: [string, unknown][]): Response {
  const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

export type Ev = [string, unknown]
export const answerEvents = (text = 'The answer', extra: Ev[] = []): Ev[] => [
  ['response.text.delta', { text, content_index: 0 }],
  ...extra,
  ['metadata', { metadata: { message_id: 42, role: 'assistant' } }],
  ['response', { metadata: { thread_id: 7, message_id: 42 } }],
  ['done', {}],
]

/** Routes Cortex calls: thread creation returns `threadId`; each run takes the next response. */
export function cortex(runs: Response[], threadId = 7) {
  const seen: { url: string; body: Record<string, unknown> }[] = []
  const fetchImpl: FetchLike = async (u, init) => {
    const url = String(u)
    seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
    if (url.endsWith('/threads')) return new Response(JSON.stringify({ thread_id: threadId }))
    const next = runs.shift()
    if (!next) throw new Error('unexpected run')
    return next
  }
  return { fetchImpl, runs: () => seen.filter((s) => s.url.includes(':run')), threads: () => seen.filter((s) => s.url.endsWith('/threads')) }
}
