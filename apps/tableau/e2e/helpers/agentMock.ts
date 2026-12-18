import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import type { Page, Request } from '@playwright/test'
import { WORKER_ORIGIN } from '../load-env.js'

const THREAD_ID = 990_000_001

/** One SSE frame in the Cortex agent:run format (see chat-core fixtures/agent-run-sandbox.txt). */
function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`
}

/** Minimal assistant turn whose text is `markdown`. */
export function sseBody(markdown: string): string {
  const assistantId = Date.now()
  return [
    frame('metadata', { metadata: { role: 'user', message_id: assistantId - 1 } }),
    frame('metadata', { metadata: { role: 'assistant', message_id: assistantId }, sequence_number: 0 }),
    frame('response.text.delta', { content_index: 0, sequence_number: 1, text: markdown }),
    frame('response.text', { content_index: 0, sequence_number: 2, text: markdown }),
    frame('response', {
      role: 'assistant',
      status: 'completed',
      schema_version: 'v2',
      content: [{ type: 'text', text: markdown }],
      metadata: { thread_id: THREAD_ID, assistant_message_id: assistantId, user_message_id: assistantId - 1 },
      sequence_number: 3,
    }),
    frame('done', '[DONE]'),
  ].join('')
}

/** Markdown with one fenced tableau-action block. */
export function actionMarkdown(action: Record<string, unknown>, lead = 'Here you go.'): string {
  return `${lead}\n\n\`\`\`tableau-action\n${JSON.stringify(action)}\n\`\`\`\n`
}

export interface AgentRunCapture {
  /** Parsed request bodies, in order. */
  bodies: Array<Record<string, unknown>>
  /** Concatenated text parts of the last request's user message (includes the context preamble). */
  lastPrompt(): string
}

function promptText(body: Record<string, unknown> | undefined): string {
  const messages = (body?.messages as Array<{ content?: Array<{ type?: string; text?: string }> }>) ?? []
  return messages.flatMap((m) => m.content ?? []).map((c) => c.text ?? '').join('\n')
}

function record(req: Request, capture: AgentRunCapture): void {
  try {
    capture.bodies.push(JSON.parse(req.postData() ?? '{}'))
  } catch {
    capture.bodies.push({})
  }
}

/** Thread create / rename / title stubs so a mocked turn never touches Cortex threads. */
async function stubThreads(page: Page): Promise<void> {
  await page.route(/\/api\/threads(\/\d+)?(\?.*)?$/, async (route) => {
    const method = route.request().method()
    if (method === 'GET' && !/\/api\/threads\/\d+/.test(route.request().url())) return route.fallback()
    const now = new Date().toISOString()
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(method === 'GET'
        ? { thread_id: THREAD_ID, messages: [] }
        : { thread_id: THREAD_ID, created_at: now, updated_at: now }),
    })
  })
  await page.route('**/api/generate-title', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ title: 'e2e' }) }))
}

/**
 * Answer every `/api/agent/run` with `reply` (a string or a per-call function) instead of the LLM.
 * The real chip and write-back code then run against the real dashboard.
 */
export async function mockAgentRun(page: Page, reply: string | ((n: number) => string)): Promise<AgentRunCapture> {
  const capture: AgentRunCapture = { bodies: [], lastPrompt: () => promptText(capture.bodies.at(-1)) }
  await stubThreads(page)
  await page.route('**/api/agent/run', (route) => {
    record(route.request(), capture)
    const md = typeof reply === 'function' ? reply(capture.bodies.length) : reply
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: sseBody(md),
    })
  })
  return capture
}

/** Let `/api/agent/run` through to the real agent but record what the extension sent. */
export async function captureAgentRun(page: Page): Promise<AgentRunCapture> {
  const capture: AgentRunCapture = { bodies: [], lastPrompt: () => promptText(capture.bodies.at(-1)) }
  await page.route('**/api/agent/run', (route) => {
    record(route.request(), capture)
    return route.fallback()
  })
  return capture
}

/**
 * Like captureAgentRun, but answers with a short canned reply so context tests do not
 * depend on (or wait for) the LLM.
 */
export async function captureAgentRunMocked(page: Page): Promise<AgentRunCapture> {
  return mockAgentRun(page, 'Noted.')
}

const DIST = resolve(process.cwd(), 'packages/tableau/dist')
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
}

/**
 * E2E_LOCAL_DIST=1: serve the extension's static assets from `packages/tableau/dist` (run
 * `npm run build -w packages/tableau` first) while `/api/*` and `/token/*` still go to the Worker.
 * Lets the suite check unreleased fixes on the live dashboard before a redeploy.
 */
export async function serveLocalDist(page: Page): Promise<void> {
  if (process.env.E2E_LOCAL_DIST !== '1') return
  if (!existsSync(resolve(DIST, 'index.html'))) {
    throw new Error('E2E_LOCAL_DIST=1 but packages/tableau/dist is missing; run npm run build -w packages/tableau')
  }
  const origin = new URL(WORKER_ORIGIN).origin
  await page.context().route((url) => url.origin === origin && !/^\/(api|token)\//.test(url.pathname), (route) => {
    const { pathname } = new URL(route.request().url())
    const rel = pathname === '/' || pathname === '' ? 'index.html' : decodeURIComponent(pathname.slice(1))
    const file = resolve(DIST, rel)
    if (!file.startsWith(DIST + sep) || !existsSync(file)) return route.fallback()
    return route.fulfill({
      status: 200,
      headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' },
      body: readFileSync(file),
    })
  })
}

/**
 * Override the author's saved context settings (`agents-embed-context`) in the extension frame
 * for this page only: nothing is written to the workbook.
 */
export async function overrideContextSettings(page: Page, overrides: Record<string, unknown>): Promise<void> {
  const host = new URL(WORKER_ORIGIN).host
  await page.addInitScript(({ host: h, overrides: o }) => {
    if (location.host !== h || location.pathname.includes('config.html')) return
    const patch = () => {
      const settings = (globalThis as any).tableau?.extensions?.settings
      if (!settings || typeof settings.get !== 'function' || settings.__e2ePatched) return
      const original = settings.get.bind(settings)
      settings.get = (key: string) => {
        if (key !== 'agents-embed-context') return original(key)
        let saved: Record<string, unknown> = {}
        try { saved = JSON.parse(original(key) ?? '{}') } catch { /* ignore */ }
        return JSON.stringify({ ...saved, ...o })
      }
      settings.__e2ePatched = true
    }
    // main.tsx reads settings right after initializeAsync resolves, so patch inside that promise.
    const timer = setInterval(() => {
      const ext = (globalThis as any).tableau?.extensions
      if (!ext || typeof ext.initializeAsync !== 'function' || ext.__e2eWrapped) return
      const init = ext.initializeAsync.bind(ext)
      ext.initializeAsync = (...args: unknown[]) => init(...args).then((r: unknown) => { patch(); return r })
      ext.__e2eWrapped = true
      clearInterval(timer)
    }, 2)
    setTimeout(() => clearInterval(timer), 30_000)
  }, { host, overrides })
}

/** Patch `GET /api/config` (the admin ceiling) for this page: the real response merged with `patch`. */
export async function overrideCeiling(page: Page, patch: Record<string, unknown>): Promise<void> {
  await page.context().route('**/api/config', async (route) => {
    const res = await route.fetch().catch(() => null)
    if (!res) return
    let body: Record<string, unknown> = {}
    try { body = await res.json() } catch { /* fall through with defaults */ }
    await route.fulfill({ response: res, status: 200, contentType: 'application/json', body: JSON.stringify({ ...body, ...patch }) }).catch(() => undefined)
  })
}

/** Answer `/api/agent/run` with a raw SSE body (e.g. a chat-core capture) instead of the LLM. */
export async function replayFixture(page: Page, body: string): Promise<AgentRunCapture> {
  const capture: AgentRunCapture = { bodies: [], lastPrompt: () => promptText(capture.bodies.at(-1)) }
  await stubThreads(page)
  await page.route('**/api/agent/run', (route) => {
    record(route.request(), capture)
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body,
    })
  })
  return capture
}
