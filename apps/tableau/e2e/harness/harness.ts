/**
 * T1 harness: the real production build of the extension (packages/tableau/dist-harness) served
 * through page.route at a fake origin, with a fake window.tableau and every /api and /oauth call
 * answered in-process. No secrets, no servers, no Tableau. Build with `npm run build:tableau:harness`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { expect, type Frame, type Page, type Request, type Route } from '@playwright/test'
import { DEFAULT_SEED, installFakeTableau, type FakeCall, type FakeSeed } from './fakeTableau.js'
import { sseBody } from '../helpers/agentMock.js'

/** localhost keeps crypto.subtle available (secure context) for the OAuth handle. */
export const HARNESS_ORIGIN = 'http://localhost:4179'
export const HARNESS_SID = 'harness-sid-0000000000000000000000000000'
const SID_KEY = 'agents-embed-tableau-oauth-sid'
const DIST = resolve(process.cwd(), 'packages/tableau/dist-harness')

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
  seed?: FakeSeed
  ceiling?: HarnessCeiling
  agents?: HarnessAgent[]
  defaultAgentFqn?: string
  sampleQuestions?: Record<string, string[]>
  threads?: HarnessThread[]
  /** Messages returned by GET /api/threads/:id. */
  threadMessages?: Record<number, unknown[]>
  /**
   * /api/agent/run reply: plain text (wrapped in a minimal turn) or a function returning a raw SSE
   * body or `{status, body}`. Specs that need a slow stream route /api/agent/run themselves.
   */
  reply?: string | ((n: number, body: Record<string, unknown> | undefined) => string | { status: number; body: string })
  /** Skip the stored sid so the extension boots signed out. */
  signedOut?: boolean
  /** Extra /api/config fields (feature flags). */
  config?: Record<string, unknown>
  /** OAuth broker behaviour for the sign-in popup flow. */
  oauth?: { initStatus?: number; afterInit?: 'done' | 'pending' | 'dead'; refreshStatus?: number }
  /**
   * Emulate the edge: answer /session/oauth and, like TABLEAU_EDGE_SESSION=required, refuse every
   * /api call but the config read without a minted X-Edge-Session. Unset, /session/* is a 404 and
   * the extension runs in direct mode (sid as X-User-Access-Token).
   */
  edge?: boolean
}

export interface ApiCall { method: string; path: string; body: unknown; headers: Record<string, string> }

export interface Harness {
  page: Page
  /** Every /api and /oauth request the extension made, in order. */
  calls: ApiCall[]
  threads: HarnessThread[]
  callsTo(method: string, path: string | RegExp): ApiCall[]
  /** Parsed /api/agent/run bodies, in order. */
  runBodies(): Array<Record<string, unknown>>
  /** Write calls recorded by the fake Tableau API. */
  tableauCalls(): Promise<FakeCall[]>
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

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

export function requireHarnessBuild(): void {
  if (!existsSync(resolve(DIST, 'index.html'))) {
    throw new Error('packages/tableau/dist-harness is missing; run `npm run build:tableau:harness` first')
  }
}

/** Register the static, Tableau and API mocks. Call before page-specific overrides, then gotoHarness. */
export async function installHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  requireHarnessBuild()
  const agents = opts.agents ?? DEFAULT_AGENTS
  const threads: HarnessThread[] = (opts.threads ?? []).map((t) => ({ ...t }))
  let nextThreadId = 990_000_100
  let runs = 0
  let initDone = false
  const sessions = new Set<string>()
  const calls: ApiCall[] = []
  const harness: Harness = {
    page,
    calls,
    threads,
    callsTo: (method, path) => calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path))),
    runBodies: () => calls.filter((c) => c.path === '/api/agent/run').map((c) => (c.body ?? {}) as Record<string, unknown>),
    tableauCalls: () => page.evaluate(() => (globalThis as any).__fakeTableau.calls as FakeCall[]),
  }

  await page.addInitScript(installFakeTableau, opts.seed ?? DEFAULT_SEED)
  if (!opts.signedOut) {
    await page.addInitScript(([k, v]) => { sessionStorage.setItem(k, v) }, [SID_KEY, HARNESS_SID] as const)
  }

  await page.route((url) => url.origin === HARNESS_ORIGIN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const { pathname } = url
    const method = req.method()

    if (/^\/(api|oauth)\//.test(pathname) || (opts.edge && pathname.startsWith('/session/'))) {
      calls.push({ method, path: pathname, body: bodyOf(req), headers: req.headers() })
      return api(route, method, url)
    }
    // The real API script would replace the fake; the fake is already installed.
    if (pathname.startsWith('/lib/tableau.extensions')) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* harness: fake installed by init script */' })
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
    const broker = (): 'done' | 'pending' | 'dead' =>
      !opts.signedOut || body?.sid === HARNESS_SID ? 'done' : initDone ? (opts.oauth?.afterInit ?? 'done') : 'pending'
    if (p === '/oauth/poll') {
      const state = broker()
      if (state === 'dead') return json(route, { error: 'unknown sid' }, 404)
      return json(route, { done: state === 'done' })
    }
    if (p === '/session/oauth') {
      const state = broker()
      if (state === 'dead') return json(route, { error: 'Unknown sid' }, 410)
      if (state === 'pending') return json(route, { error: 'Sign-in pending' }, 409)
      const session = `harness-edge-session-${sessions.size + 1}`
      sessions.add(session)
      return json(route, { session, expiresIn: 600 })
    }
    if (opts.edge && p.startsWith('/api/') && p !== '/api/config') {
      const presented = route.request().headers()['x-edge-session']
      if (!presented || !sessions.has(presented)) return json(route, { error: 'Unauthorized' }, 401)
    }
    if (p === '/oauth/init') {
      const status = opts.oauth?.initStatus ?? 200
      if (status !== 200) return json(route, { error: 'init failed' }, status)
      initDone = true
      return json(route, { ticket: 'harness-ticket' })
    }
    if (p === '/oauth/refresh') {
      const status = opts.oauth?.refreshStatus ?? 200
      return json(route, status === 200 ? { ok: true } : { error: 'refresh failed' }, status)
    }
    if (p === '/api/config') {
      return json(route, {
        allowSummaryData: true,
        maxSummaryRows: 500,
        allowWriteback: false,
        writebackKinds: [],
        ...opts.ceiling,
        defaultAgentFqn: opts.defaultAgentFqn ?? agents[0]?.fqn ?? '',
        ...opts.config,
      })
    }
    if (p === '/api/agents') return json(route, agents)
    if (p === '/api/agents/sample-questions') {
      const fqn = url.searchParams.get('fqn') ?? ''
      return json(route, { questions: opts.sampleQuestions?.[fqn] ?? [] })
    }
    if (p === '/api/agents/details') {
      const fqn = url.searchParams.get('fqn') ?? ''
      return json(route, { sampleQuestions: opts.sampleQuestions?.[fqn] ?? [], tools: [], dataSources: [], skills: [], mcpServers: [] })
    }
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

/** The extension's document. The harness has no Tableau iframe, so the page's main frame. */
export function harnessFrame(page: Page): Frame {
  return page.mainFrame()
}

export async function gotoHarness(page: Page, path = '/index.html'): Promise<void> {
  await page.goto(`${HARNESS_ORIGIN}${path}`)
}

/** Install mocks, load the extension and wait until the composer is usable. */
export async function openHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  const h = await installHarness(page, opts)
  await gotoHarness(page)
  if (!opts.signedOut) await expect(harnessComposer(page)).toBeVisible({ timeout: 20_000 })
  return h
}

export function harnessComposer(page: Page) {
  return page.getByTestId('lexical-composer-input')
    .or(page.getByPlaceholder('Ask anything...'))
    .or(page.getByLabel('Message'))
    .first()
}

/** Type a prompt and send it. */
export async function harnessAsk(page: Page, text: string): Promise<void> {
  const box = harnessComposer(page)
  await box.click()
  await box.fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}
