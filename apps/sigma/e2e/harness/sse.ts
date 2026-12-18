/**
 * SSE bodies for the harness: chat-core captures, error frames, cut streams, and a tiny local
 * server for responses that must arrive over time (page.route can only fulfil a whole body).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Page, Route } from '@playwright/test'

const CHAT_CORE = resolve(process.cwd(), 'packages/chat-core')

/** Captured agent:run streams shipped with chat-core. */
export const FIXTURES = {
  /** Thinking, tools, chart, table, suggested queries. */
  chart: 'test/fixtures/agent-run-sse.txt',
  /** Text annotations (citations), warning, suggested queries. */
  citations: 'test/fixtures/agent-run-citations-sse.txt',
  /** Metadata frames with thread ids, suggested queries. */
  threaded: 'test/fixtures/agent-run-threaded-sse.txt',
  /** Table plus suggested queries from a live run. */
  table: 'src/test/fixtures/agent-run-live.txt',
} as const

export function fixtureSse(name: keyof typeof FIXTURES): string {
  return readFileSync(resolve(CHAT_CORE, FIXTURES[name]), 'utf8')
}

export function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`
}

function final(text: string, extra: Record<string, unknown> = {}): string {
  return frame('response', {
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'text', text }],
    metadata: { thread_id: 990_000_001 },
    ...extra,
  })
}

/** Text deltas that answer `text`, ending with response + done. */
export function textTurn(text: string, opts: { suggestions?: string[] } = {}): string {
  return [
    frame('response.text.delta', { content_index: 0, sequence_number: 1, text }),
    frame('response.text', { content_index: 0, sequence_number: 2, text }),
    ...(opts.suggestions ? [frame('response.suggested_queries', { suggested_queries: opts.suggestions.map((query) => ({ query })) })] : []),
    final(text),
    frame('done', '[DONE]'),
  ].join('')
}

/** An `error` frame after some partial text. */
export function sseError(code: string, message: string): string {
  return frame('response.text.delta', { content_index: 0, sequence_number: 1, text: 'Working on it' })
    + frame('error', { code, message, request_id: 'req-harness-1' })
}

/** The full answer streamed, then the body ends with no `response` or `done` frame. */
export function sseCutAfterAnswer(text: string): string {
  return frame('response.text.delta', { content_index: 0, sequence_number: 1, text })
    + frame('response.text', { content_index: 0, sequence_number: 2, text })
}

/** A map artifact. The chat-core capture has no `response` frame, so one is added. */
export function mapTurn(): string {
  const body = readFileSync(resolve(CHAT_CORE, 'test/fixtures/response-map-sse.txt'), 'utf8')
  const map = body.split('event: done')[0]
  return map + textTurn('Here are the store locations.')
}

/** A two-column table with `rows` rows, reporting `numRows` total (more than `rows` truncates). */
export function tableTurn(rows: number, numRows = rows): string {
  const data = Array.from({ length: rows }, (_, i) => [`Region ${i + 1}`, String((i + 1) * 1000)])
  return frame('response.table', {
    content_index: 1,
    sequence_number: 1,
    title: 'Sales by Region',
    tool_use_id: 'toolu_harness_1',
    result_set: {
      data,
      resultSetMetaData: {
        format: 'jsonv2',
        numRows,
        partition: 0,
        rowType: [
          { name: 'REGION', type: 'text', nullable: true, length: 16777216, precision: 0, scale: 0 },
          { name: 'TOTAL_SALES', type: 'fixed', nullable: true, length: 0, precision: 38, scale: 0 },
        ],
      },
    },
  }) + textTurn('Here is the table.')
}

export const SSE_HEADERS = { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }

export function fulfillSse(route: Route, body: string): Promise<void> {
  return route.fulfill({ status: 200, headers: SSE_HEADERS, body })
}

export interface SlowSseOptions {
  chunks: string[]
  delayMs: number
}

/**
 * Answer `/api/agent/run` from an in-page fetch shim that emits `chunks` every `delayMs`, so the
 * browser sees a stream arrive over time (page.route can only fulfil a whole body). The shim honours
 * the AbortSignal and records it on window.__slowSse. Call before gotoHarness.
 */
export async function installSlowSse(page: Page, opts: SlowSseOptions): Promise<void> {
  await page.addInitScript(({ chunks, delayMs }) => {
    const w = globalThis as any
    const state = { started: 0, aborted: 0, finished: 0 }
    w.__slowSse = state
    const realFetch = w.fetch.bind(w)
    w.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!new URL(url, location.href).pathname.endsWith('/api/agent/run')) return realFetch(input, init)
      state.started += 1
      const signal = init?.signal ?? undefined
      const enc = new TextEncoder()
      let timer: ReturnType<typeof setInterval> | undefined
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          let i = 0
          const abort = () => {
            if (timer) clearInterval(timer)
            state.aborted += 1
            try { controller.error(new DOMException('The user aborted a request.', 'AbortError')) } catch { /* closed */ }
          }
          if (signal?.aborted) return abort()
          signal?.addEventListener('abort', abort, { once: true })
          timer = setInterval(() => {
            if (i >= chunks.length) {
              clearInterval(timer)
              state.finished += 1
              controller.close()
              return
            }
            controller.enqueue(enc.encode(chunks[i++]))
          }, delayMs)
        },
        cancel() { if (timer) clearInterval(timer); state.aborted += 1 },
      })
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  }, opts)
}

export function slowSseState(page: Page): Promise<{ started: number; aborted: number; finished: number }> {
  return page.evaluate(() => (globalThis as any).__slowSse)
}
