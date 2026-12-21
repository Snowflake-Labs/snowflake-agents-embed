/**
 * T1 harness: the unchanged production bundle (packages/powerbi/dist-harness/visual.js, stamped per test with the same
 * stampBundle() the .pbiviz packager uses) inside a sandboxed iframe (Origin: null, like the Power BI visual sandbox) of a
 * fake report page, driven by a fake visual host (fakeVisualHost.ts). Every edge call (/token/exchange, /session/*, /api/*)
 * is answered in-process with the edge's CORS headers. No secrets, no servers, no Fabric, no Snowflake.
 * Build with `npm run build:powerbi:harness`.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, type Frame, type FrameLocator, type Page, type Request, type Route } from '@playwright/test'
import { DEFAULT_HOST, hostJs, type FakeHostConfig, type HostCall } from './fakeVisualHost.js'
import { sseBody } from '../helpers/agentMock.js'
import { requireFreshHarness } from '../../../../e2e/shared/harness-build.js'

export const REPORT_ORIGIN = 'https://app.powerbi.harness.test'
export const VISUAL_ORIGIN = 'https://visual.powerbi.harness.test'
export const EDGE_ORIGIN = 'https://powerbi-edge.harness.test'
export const SHARED_SECRET = 'harness-shared-secret-not-a-secret'
export const THREAD_ID = 990_000_001
const DIST = resolve(process.cwd(), 'packages/powerbi/dist-harness')
const PACKAGER = pathToFileURL(resolve(process.cwd(), 'packages/powerbi/scripts/package-pbiviz.mjs')).href

export const ALL_KINDS = ['applyFilter', 'clearFilter', 'selectMarks', 'changeParameter', 'openUrl']

/** The edge's CORS headers (packages/powerbi-edge/src/proxy.ts): the sandbox sends Origin: null, so no allow-list. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'X-Edge-Session, X-Agents-Session, Content-Type, Accept, Accept-Language',
  'access-control-expose-headers': 'Content-Type, Retry-After',
}

export type AuthMode = 'entra-sso' | 'gateway' | 'shared-secret'

export interface Ceiling {
  allowSummaryData?: boolean
  maxSummaryRows?: number
  allowWriteback?: boolean
  writebackKinds?: string[]
}

type Reply = string | { status: number; body?: unknown }

export interface HarnessOptions {
  /** Stamped into visual.js like POWERBI_AUTH_MODE at packaging (default entra-sso). */
  authMode?: AuthMode
  /** Fake host overrides (data view, AAD status, locale). */
  host?: Partial<FakeHostConfig>
  /** Format-pane values (dataView.metadata.objects), e.g. { writeback: { openUrl: false } }. */
  objects?: Record<string, Record<string, unknown>>
  /** /api/config admin ceiling (default: write-back on for every kind). */
  ceiling?: Ceiling
  /** /api/agent/run reply: markdown, or a function returning markdown or a status and JSON body. */
  reply?: string | ((n: number, body: Record<string, unknown> | undefined) => Reply)
  /** GET /api/threads/:id messages. */
  threadMessages?: Record<number, unknown[]>
  /** /token/exchange (n counts from 1): a status and body, 'network' to fail it, or undefined for a minted session. */
  exchange?: (n: number) => { status: number; body?: unknown } | 'network' | undefined
  /** Gateway device-code flow: /session/start and successive /session/poll replies. */
  gateway?: {
    start?: { status: number; body?: unknown } | 'network'
    /** Consumed in order, the last one repeating; a bare { status: 200 } mints a session (the default). */
    poll?: Array<{ status: number; body?: unknown } | 'network'>
  }
  /** Answer every /api/* call with this status (after sign-in), or fail it at the network. */
  api?: { status: number; body?: unknown } | 'network'
}

export interface ApiCall { method: string; path: string; body: unknown; headers: Record<string, string> }

export interface Harness {
  page: Page
  /** The visual's document (the sandboxed iframe). */
  app: FrameLocator
  frame(): Frame
  /** Edge calls in order (preflights excluded). */
  calls: ApiCall[]
  callsTo(method: string, path: string | RegExp): ApiCall[]
  /** Parsed /api/agent/run bodies. */
  runBodies(): Array<Record<string, unknown>>
  /** Text the visual sent in the last run (the user message, including the context preamble). */
  lastPrompt(): string
  hostCalls(method?: string): Promise<HostCall[]>
  /** Push a data view update from the report. */
  update(patch: { jsonFilters?: unknown[]; rows?: unknown[][]; objects?: Record<string, Record<string, unknown>>; viewport?: { width: number; height: number } }): Promise<void>
  /** The report selects `n` data points on this visual. */
  select(n: number): Promise<void>
}

const stamped = new Map<string, string>()

async function visualJs(authMode: AuthMode): Promise<string> {
  const hit = stamped.get(authMode)
  if (hit) return hit
  const { stampBundle } = (await import(PACKAGER)) as { stampBundle(js: string, o: { edgeUrl: string; authMode: string; sharedSecret: string }): string }
  const js = stampBundle(readFileSync(resolve(DIST, 'visual.js'), 'utf8'), {
    edgeUrl: EDGE_ORIGIN,
    authMode,
    sharedSecret: authMode === 'shared-secret' ? SHARED_SECRET : '',
  })
  stamped.set(authMode, js)
  return js
}

function bodyOf(req: Request): unknown {
  const raw = req.postData()
  if (!raw) return undefined
  try { return JSON.parse(raw) } catch { return raw }
}

function promptText(body: Record<string, unknown> | undefined): string {
  const messages = (body?.messages as Array<{ content?: Array<{ text?: string }> }>) ?? []
  return messages.flatMap((m) => m.content ?? []).map((c) => c.text ?? '').join('\n')
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) })

function reportHtml(): string {
  // The service frames each visual with sandbox="allow-scripts ..." and no allow-same-origin, so its origin is opaque.
  return `<!doctype html><meta charset="utf-8"><title>fake power bi report</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe id="visual" title="Snowflake Agent" sandbox="allow-scripts allow-popups allow-forms allow-downloads" src="${VISUAL_ORIGIN}/index.html"></iframe>`
}

export function requireHarnessBuild(): void {
  requireFreshHarness('powerbi', 'build:powerbi:harness')
}

export async function installHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  requireHarnessBuild()
  const authMode = opts.authMode ?? 'entra-sso'
  const hostCfg: FakeHostConfig = {
    ...DEFAULT_HOST,
    ...opts.host,
    dataView: { ...(opts.host?.dataView ?? DEFAULT_HOST.dataView), objects: { ...(opts.host?.dataView ?? DEFAULT_HOST.dataView).objects, ...opts.objects } },
  }
  const calls: ApiCall[] = []
  const sessions = new Set<string>()
  let runs = 0
  let exchanges = 0
  let polls = 0

  const frame = () => {
    const f = page.frames().find((x) => x.url().startsWith(`${VISUAL_ORIGIN}/`))
    if (!f) throw new Error('visual frame not found')
    return f
  }
  const harness: Harness = {
    page,
    app: page.frameLocator('#visual'),
    frame,
    calls,
    callsTo: (method, path) => calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path))),
    runBodies: () => calls.filter((c) => c.path === '/api/agent/run').map((c) => (c.body ?? {}) as Record<string, unknown>),
    lastPrompt: () => promptText(harness.runBodies().at(-1)),
    hostCalls: async (method) => {
      const all = (await frame().evaluate(() => (window as any).__hostCalls)) as HostCall[]
      return method ? all.filter((c) => c.method === method) : all
    },
    update: (patch) => frame().evaluate((p) => (window as any).__update(p), patch),
    select: (n) => frame().evaluate((c) => (window as any).__select(c), n),
  }

  await page.route((url) => url.origin === REPORT_ORIGIN, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: reportHtml() }))

  await page.route((url) => url.origin === VISUAL_ORIGIN, async (route) => {
    const { pathname } = new URL(route.request().url())
    const headers = { 'cache-control': 'no-store' }
    if (pathname === '/index.html') return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' }, body: readFileSync(resolve(DIST, 'index.html')) })
    if (pathname === '/visual.css') return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'text/css; charset=utf-8' }, body: readFileSync(resolve(DIST, 'visual.css')) })
    if (pathname === '/visual.js') return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' }, body: await visualJs(authMode) })
    if (pathname === '/host.js') return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' }, body: hostJs(hostCfg) })
    return route.fulfill({ status: 404, body: 'not found' })
  })

  const mint = (route: Route, extra: Record<string, unknown> = {}) => {
    const edgeSession = `harness-edge-session-${sessions.size + 1}`
    sessions.add(edgeSession)
    return json(route, { edgeSession, expiresIn: 3600, ...extra })
  }
  const answer = (route: Route, r: { status: number; body?: unknown } | 'network' | undefined, fallback: () => Promise<void>) => {
    if (r === 'network') return route.abort('failed')
    if (r) return json(route, r.body ?? {}, r.status)
    return fallback()
  }

  await page.route((url) => url.origin === EDGE_ORIGIN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const p = url.pathname
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const body = bodyOf(req) as Record<string, unknown> | undefined
    calls.push({ method: req.method(), path: p, body, headers: req.headers() })

    if (p === '/token/exchange') {
      exchanges += 1
      const r = opts.exchange?.(exchanges)
      return answer(route, r, () => (body?.entraToken === hostCfg.aadToken ? mint(route) : json(route, { error: 'Unauthorized' }, 401)))
    }
    if (p === '/session/start') {
      return answer(route, opts.gateway?.start, () => json(route, {
        deviceCode: 'harness-device-code', userCode: 'HARN-ESS1', verificationUri: 'https://microsoft.com/devicelogin', expiresIn: 900, interval: 2,
      }))
    }
    if (p === '/session/poll') {
      const seq = opts.gateway?.poll ?? []
      const r = seq[Math.min(polls++, seq.length - 1)]
      // A bare 200 (or no script) is a finished sign-in: mint a session like the edge does.
      if (!r || (r !== 'network' && r.status === 200 && r.body === undefined)) return mint(route, { status: 'ok' })
      return answer(route, r, async () => {})
    }
    if (!p.startsWith('/api/')) return json(route, { error: 'Not found' }, 404)

    // The edge gate (proxy.ts authenticate): the shared secret, or a session this edge minted.
    const h = req.headers()
    const authed = (authMode === 'shared-secret' && h['x-agents-session'] === SHARED_SECRET) || sessions.has(h['x-edge-session'] ?? '')
    if (!authed) return json(route, { error: 'Unauthorized' }, 401)
    if (opts.api) return answer(route, opts.api, async () => {})

    if (p === '/api/config') {
      const ceiling = { allowSummaryData: true, maxSummaryRows: 500, allowWriteback: true, writebackKinds: ALL_KINDS, ...opts.ceiling }
      return json(route, { ...ceiling, adminCeiling: ceiling })
    }
    if (p === '/api/agents') return json(route, [{ fqn: 'E2E_DB.AGENTS.SALES_AGENT', displayName: 'Sales Agent', description: 'Superstore sales' }])
    if (p === '/api/agents/sample-questions') return json(route, { questions: [] })
    if (p === '/api/agents/details') return json(route, { sampleQuestions: [], tools: [], dataSources: [], skills: [], mcpServers: [] })
    if (p === '/api/mcp/connections') return json(route, { coworkUrl: '', servers: [] })
    if (p === '/api/telemetry') return route.fulfill({ status: 204, headers: CORS })
    if (p === '/api/feedback') return json(route, { ok: true })
    if (p === '/api/generate-title') return json(route, { title: 'Harness chat' })
    if (p === '/api/threads/search') return json(route, { threads: [] })
    if (p === '/api/threads') {
      if (req.method() === 'GET') return json(route, { threads: [] })
      const iso = new Date().toISOString()
      return json(route, { thread_id: THREAD_ID, created_at: iso, updated_at: iso })
    }
    const thread = /^\/api\/threads\/(\d+)$/.exec(p)
    if (thread) {
      const id = Number(thread[1])
      return json(route, { thread_id: id, thread_name: 'Saved chat', messages: opts.threadMessages?.[id] ?? [] })
    }
    if (p === '/api/agent/run') {
      runs += 1
      const r = typeof opts.reply === 'function' ? opts.reply(runs, body) : (opts.reply ?? 'Hello from the harness.')
      if (typeof r !== 'string') return json(route, r.body ?? {}, r.status)
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: sseBody(r) })
    }
    return json(route, { error: `harness: no mock for ${req.method()} ${p}` }, 404)
  })

  return harness
}

/** Install mocks and load the fake report (does not wait for sign-in). */
export async function loadHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  const h = await installHarness(page, opts)
  await page.goto(`${REPORT_ORIGIN}/`)
  return h
}

/** Install mocks, load the report and wait until the composer is usable. */
export async function openHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  const h = await loadHarness(page, opts)
  await expect(composer(h.app)).toBeVisible({ timeout: 20_000 })
  return h
}

export function composer(app: FrameLocator) {
  return app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).first()
}

export async function ask(app: FrameLocator, text: string): Promise<void> {
  const box = composer(app)
  await box.click()
  await box.fill(text)
  const send = app.getByRole('button', { name: 'Send', exact: true })
  await expect(send).toBeEnabled()
  await send.click()
}

/** Wait for the latest assistant turn to finish streaming. */
export async function waitDone(app: FrameLocator): Promise<void> {
  await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 15_000 })
}

/** The action UI (chip, status or error) of the latest assistant turn. */
export function actionUi(app: FrameLocator) {
  return app.locator('.turn-assistant').last().locator('.writeback-action-chip, .writeback-action-status, .writeback-action-error')
}
