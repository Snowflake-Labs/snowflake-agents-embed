import type { BrowserContext, Request, Route } from '@playwright/test'
import { EDGE_ORIGIN } from '../load-env.js'

const THREAD_ID = 990_000_001

/** The visual runs in a sandbox with Origin: null, so every mocked response needs CORS headers. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`
}

/** Minimal Cortex agent:run turn whose text is `markdown`. */
export function sseBody(markdown: string): string {
  const id = Date.now()
  return [
    frame('metadata', { metadata: { role: 'user', message_id: id - 1 } }),
    frame('metadata', { metadata: { role: 'assistant', message_id: id }, sequence_number: 0 }),
    frame('response.text.delta', { content_index: 0, sequence_number: 1, text: markdown }),
    frame('response.text', { content_index: 0, sequence_number: 2, text: markdown }),
    frame('response', {
      role: 'assistant',
      status: 'completed',
      schema_version: 'v2',
      content: [{ type: 'text', text: markdown }],
      metadata: { thread_id: THREAD_ID, assistant_message_id: id, user_message_id: id - 1 },
      sequence_number: 3,
    }),
    frame('done', '[DONE]'),
  ].join('')
}

/** Markdown with one fenced powerbi-action block. */
export function actionMarkdown(action: Record<string, unknown>, lead = 'Here you go.'): string {
  return `${lead}\n\n\`\`\`powerbi-action\n${JSON.stringify(action)}\n\`\`\`\n`
}

export interface AgentRunCapture {
  bodies: Array<Record<string, unknown>>
  /** User-message text of the last request (includes the context preamble). */
  lastPrompt(): string
}

export interface AdminCeilingOverride {
  allowSummaryData?: boolean
  maxSummaryRows?: number
  allowWriteback?: boolean
  writebackKinds?: string[]
}

export interface MockOptions {
  reply?: string | ((n: number) => string)
  /** Served from /api/config; defaults to write-back allowed for all kinds. */
  ceiling?: AdminCeilingOverride
}

function promptText(body: Record<string, unknown> | undefined): string {
  const messages = (body?.messages as Array<{ content?: Array<{ text?: string }> }>) ?? []
  return messages.flatMap((m) => m.content ?? []).map((c) => c.text ?? '').join('\n')
}

function parseBody(req: Request): Record<string, unknown> {
  try {
    return JSON.parse(req.postData() ?? '{}')
  } catch {
    return {}
  }
}

const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) })

/**
 * Answer the visual's edge calls (`/api/*`) without touching the agent or Snowflake.
 * Context-level so it applies inside the report's nested iframes.
 */
export async function mockEdge(context: BrowserContext, opts: MockOptions = {}): Promise<AgentRunCapture> {
  const capture: AgentRunCapture = { bodies: [], lastPrompt: () => promptText(capture.bodies.at(-1)) }
  const ceiling = {
    allowSummaryData: true,
    maxSummaryRows: 500,
    allowWriteback: true,
    writebackKinds: ['applyFilter', 'clearFilter', 'selectMarks', 'changeParameter', 'openUrl'],
    ...opts.ceiling,
  }
  await context.route(`${EDGE_ORIGIN}/**`, async (route) => {
    const req = route.request()
    const { pathname } = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    if (pathname === '/api/agent/run') {
      capture.bodies.push(parseBody(req))
      const md = typeof opts.reply === 'function' ? opts.reply(capture.bodies.length) : (opts.reply ?? 'Noted.')
      return route.fulfill({
        status: 200,
        headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        body: sseBody(md),
      })
    }
    if (pathname === '/api/config') return json(route, { richComposer: true, adminCeiling: ceiling, ...ceiling })
    if (pathname === '/api/agents') return json(route, [{ fqn: 'DB.SCH.AGENT', displayName: 'Superstore agent' }])
    if (pathname === '/api/generate-title') return json(route, { title: 'e2e' })
    if (/^\/api\/threads/.test(pathname)) {
      const now = new Date().toISOString()
      return json(route, req.method() === 'GET' ? { thread_id: THREAD_ID, messages: [] } : { thread_id: THREAD_ID, created_at: now, updated_at: now })
    }
    if (pathname === '/api/telemetry') return route.fulfill({ status: 204, headers: CORS })
    return route.fulfill({ status: 404, headers: CORS })
  })
  return capture
}
