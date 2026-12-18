/**
 * T1 harness: the real production build of the SPA (packages/salesforce/dist-harness) served
 * through page.route at a fake edge origin, inside an iframe of a fake LWC parent served at a
 * different origin. The parent answers bridge messages with origin and source pinning, and every
 * /api and /session call is answered in-process. No secrets, no servers, no Salesforce.
 * Build with `npm run build:salesforce:harness`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { expect, type FrameLocator, type Page, type Request, type Route } from '@playwright/test'
import { DEFAULT_INIT, parentScript, type BridgeCall, type FakeInit } from './fakeLwcParent.js'
import { sseBody } from './sse.js'

/** localhost keeps crypto.subtle available (secure context); the two ports are two origins. */
export const SPA_ORIGIN = 'http://localhost:4179'
export const PARENT_ORIGIN = 'http://localhost:4181'
export const HARNESS_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2ln'
const DIST = resolve(process.cwd(), 'packages/salesforce/dist-harness')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
}

export interface HarnessCeiling {
  allowSummaryData?: boolean
  maxSummaryRows?: number
  allowWriteback?: boolean
  writebackKinds?: string[]
}

export interface HarnessAgent { fqn: string; displayName: string; description?: string }
export interface HarnessThread { thread_id: number; thread_name?: string; created_at?: string; updated_at?: string }

export interface HarnessOptions {
  /** Overrides on the bridge `init` reply. `context: null` simulates a non-record page. */
  init?: Partial<Omit<FakeInit, 'settings'>> & { settings?: Partial<FakeInit['settings']> }
  /** getJwt reply; `null` makes the parent answer with an error. */
  jwt?: string | null
  /** Per action kind: error text the parent answers with. */
  actionErrors?: Record<string, string>
  ceiling?: HarnessCeiling
  agents?: HarnessAgent[]
  defaultAgentFqn?: string
  threads?: HarnessThread[]
  threadMessages?: Record<number, unknown[]>
  /** /api/agent/run reply: plain text or a function returning a raw SSE body or {status, body}. */
  reply?: string | ((n: number, body: Record<string, unknown> | undefined) => string | { status: number; body: string })
  /** Status for POST /session/jwt (default 200). */
  sessionStatus?: number
  /** Query override for the SPA iframe (default lex + edge). */
  query?: string
  config?: Record<string, unknown>
}

export interface ApiCall { method: string; path: string; body: unknown; headers: Record<string, string> }

export interface Harness {
  page: Page
  /** The SPA inside the fake parent. */
  app: FrameLocator
  calls: ApiCall[]
  threads: HarnessThread[]
  callsTo(method: string, path: string | RegExp): ApiCall[]
  runBodies(): Array<Record<string, unknown>>
  /** Bridge requests the parent saw from the SPA, in order. */
  bridgeCalls(): Promise<BridgeCall[]>
  /** Action payloads the parent executed. */
  actions(): Promise<Array<Record<string, unknown>>>
  /** Messages the parent dropped for a wrong origin or source. */
  rejected(): Promise<number>
}

export const DEFAULT_AGENTS: HarnessAgent[] = [
  { fqn: 'E2E_DB.AGENTS.SALES_AGENT', displayName: 'Sales Agent', description: 'Superstore sales' },
  { fqn: 'E2E_DB.AGENTS.OPS_AGENT', displayName: 'Ops Agent', description: 'Shipping and returns' },
]

function bodyOf(req: Request): unknown {
  const raw = req.postData()
  if (!raw) return undefined
  try { return JSON.parse(raw) } catch { return raw }
}

const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

export function requireHarnessBuild(): void {
  if (!existsSync(resolve(DIST, 'index.html'))) {
    throw new Error('packages/salesforce/dist-harness is missing; run `npm run build:salesforce:harness` first')
  }
}

function parentHtml(cfg: unknown, query: string): string {
  return `<!doctype html><meta charset="utf-8"><title>fake lwc parent</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe id="spa" src="${SPA_ORIGIN}/index.html?${query}"></iframe>
<script>window.__cfg = ${JSON.stringify(cfg).replace(/</g, '\\u003c')};(${parentScript.toString()})()</script>`
}

export async function installHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  requireHarnessBuild()
  const agents = opts.agents ?? DEFAULT_AGENTS
  const threads: HarnessThread[] = (opts.threads ?? []).map((t) => ({ ...t }))
  let nextThreadId = 990_000_100
  let runs = 0
  const sessions = new Set<string>()
  const calls: ApiCall[] = []
  const init: FakeInit = {
    ...DEFAULT_INIT,
    ...opts.init,
    settings: { ...DEFAULT_INIT.settings, ...opts.init?.settings },
  } as FakeInit
  const cfg = { init, jwt: opts.jwt === undefined ? HARNESS_JWT : opts.jwt, actionErrors: opts.actionErrors }
  const query = opts.query ?? `lex=${encodeURIComponent(PARENT_ORIGIN)}&edge=${encodeURIComponent(SPA_ORIGIN)}`

  const harness: Harness = {
    page,
    app: page.frameLocator('#spa'),
    calls,
    threads,
    callsTo: (method, path) => calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path))),
    runBodies: () => calls.filter((c) => c.path === '/api/agent/run').map((c) => (c.body ?? {}) as Record<string, unknown>),
    bridgeCalls: () => page.evaluate(() => (window as any).__bridgeCalls as BridgeCall[]),
    actions: () => page.evaluate(() => (window as any).__actions as Array<Record<string, unknown>>),
    rejected: () => page.evaluate(() => (window as any).__rejected as number),
  }

  await page.route((url) => url.origin === PARENT_ORIGIN, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: parentHtml(cfg, query) }))

  await page.route((url) => url.origin === SPA_ORIGIN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const { pathname } = url
    const method = req.method()

    if (/^\/(api|session)\//.test(pathname)) {
      calls.push({ method, path: pathname, body: bodyOf(req), headers: req.headers() })
      return api(route, method, url)
    }
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1))
    const file = resolve(DIST, rel)
    if (!file.startsWith(DIST + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: 'not found' })
    return route.fulfill({
      status: 200,
      headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' },
      body: readFileSync(file),
    })
  })

  async function api(route: Route, method: string, url: URL): Promise<void> {
    const p = url.pathname
    const body = bodyOf(route.request()) as Record<string, unknown> | undefined
    if (p === '/session/jwt') {
      const status = opts.sessionStatus ?? 200
      if (status !== 200) return json(route, { error: 'Invalid token' }, status)
      if (body?.jwt !== HARNESS_JWT) return json(route, { error: 'Invalid token' }, 401)
      const session = `harness-edge-session-${sessions.size + 1}`
      sessions.add(session)
      return json(route, { session, expiresIn: 900 })
    }
    if (p.startsWith('/session/')) return json(route, { error: 'Not available in this auth mode' }, 409)
    if (p !== '/api/config') {
      const presented = route.request().headers()['x-edge-session']
      if (!presented || !sessions.has(presented)) return json(route, { error: 'Unauthorized' }, 401)
    }
    if (p === '/api/config') {
      return json(route, {
        allowSummaryData: true,
        maxSummaryRows: 500,
        allowWriteback: true,
        writebackKinds: ['navigateToRecord', 'navigateToList', 'openUrl', 'updateField', 'createTask'],
        ...opts.ceiling,
        defaultAgentFqn: opts.defaultAgentFqn ?? agents[0]?.fqn ?? '',
        ...opts.config,
      })
    }
    if (p === '/api/agents') return json(route, agents)
    if (p === '/api/agents/sample-questions') return json(route, { questions: [] })
    if (p === '/api/agents/details') return json(route, { sampleQuestions: [], tools: [], dataSources: [], skills: [], mcpServers: [] })
    if (p === '/api/mcp/connections') return json(route, { coworkUrl: '', servers: [] })
    if (p === '/api/telemetry') return route.fulfill({ status: 204 })
    if (p === '/api/feedback') return json(route, { ok: true })
    if (p === '/api/generate-title') return json(route, { title: 'Harness chat' })
    if (p === '/api/threads/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      return json(route, { threads: threads.filter((t) => (t.thread_name ?? '').toLowerCase().includes(q)) })
    }
    if (p === '/api/threads') {
      if (method === 'GET') return json(route, { threads })
      const iso = new Date().toISOString()
      const t = { thread_id: nextThreadId++, created_at: iso, updated_at: iso }
      threads.unshift(t)
      return json(route, t)
    }
    const m = /^\/api\/threads\/(\d+)$/.exec(p)
    if (m) {
      const id = Number(m[1])
      const t = threads.find((x) => x.thread_id === id)
      if (method === 'DELETE') {
        const i = threads.findIndex((x) => x.thread_id === id)
        if (i >= 0) threads.splice(i, 1)
        return json(route, { ok: true })
      }
      if (method === 'POST') {
        if (t && typeof body?.thread_name === 'string') t.thread_name = body.thread_name
        return json(route, { ok: true })
      }
      return json(route, { thread_id: id, thread_name: t?.thread_name, messages: opts.threadMessages?.[id] ?? [] })
    }
    if (p === '/api/agent/run') {
      runs += 1
      const r = typeof opts.reply === 'function' ? opts.reply(runs, body) : sseBody(opts.reply ?? 'Hello from the harness.')
      if (typeof r === 'object') return json(route, { error: r.body }, r.status)
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: r })
    }
    return json(route, { error: `harness: no mock for ${method} ${p}` }, 404)
  }

  return harness
}

export async function gotoHarness(page: Page): Promise<void> {
  await page.goto(`${PARENT_ORIGIN}/`)
}

/** Install mocks, load the page and wait until the composer is usable. */
export async function openHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  const h = await installHarness(page, opts)
  await gotoHarness(page)
  await expect(harnessComposer(h.app)).toBeVisible({ timeout: 20_000 })
  return h
}

export function harnessComposer(app: FrameLocator) {
  return app.getByTestId('lexical-composer-input')
    .or(app.getByPlaceholder('Ask anything...'))
    .or(app.getByLabel('Message'))
    .first()
}

export async function harnessAsk(app: FrameLocator, text: string): Promise<void> {
  const box = harnessComposer(app)
  await box.click()
  await box.fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
}
