/**
 * T1 harness: the real production build of the SPA (packages/sap/dist-harness) served through
 * page.route at a fake edge origin under /embed/, inside an iframe of a fake Fiori launchpad page
 * served at a different origin. The page answers bridge messages with origin and source pinning, and
 * every /session and /api call is answered in-process. No secrets, no servers, no SAP.
 * Build with `npm run build:sap:harness`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { expect, type FrameLocator, type Page, type Request, type Route } from '@playwright/test'
import { DEFAULT_INIT, bridgeScript, type BridgeCall, type FakeInit } from './fakeFlpPage.js'
import { sseBody } from './sse.js'

/** localhost keeps crypto.subtle available (secure context); the two ports are two origins. */
export const EDGE_ORIGIN = 'http://localhost:4189'
export const PARENT_ORIGIN = 'http://localhost:4191'
export const HARNESS_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2ln'
const DIST = resolve(process.cwd(), 'packages/sap/dist-harness')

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

export const ALL_KINDS = ['openApp', 'openUrl', 'setFilter', 'addNote', 'updateField', 'createDraft']

export interface HarnessOptions {
  /** /session/info mode (default external-oauth). */
  mode?: 'external-oauth' | 'pat' | 'keypair-service' | 'local-pat'
  /** Overrides on the bridge `init` reply. `context: null` simulates a page without a record. */
  init?: Partial<Omit<FakeInit, 'settings'>> & { settings?: Partial<FakeInit['settings']> }
  /** getJwt reply; `null` makes the page answer with an error. */
  jwt?: string | null
  actionErrors?: Record<string, string>
  /** /api/config write-back ceiling (default: every kind allowed). */
  ceiling?: { allowWriteback?: boolean; writebackKinds?: string[] }
  /** /api/agent/run reply: plain markdown or a function returning a raw SSE body. */
  reply?: string | ((n: number, body: Record<string, unknown> | undefined) => string)
  /** Status for the session mint (default 200). */
  sessionStatus?: number
  /** Query for the SPA iframe (default inst=<parent origin>). */
  query?: string
}

export interface ApiCall { method: string; path: string; body: unknown; headers: Record<string, string> }

export interface Harness {
  page: Page
  /** The SPA inside the fake launchpad page. */
  app: FrameLocator
  calls: ApiCall[]
  callsTo(method: string, path: string | RegExp): ApiCall[]
  runBodies(): Array<Record<string, unknown>>
  bridgeCalls(): Promise<BridgeCall[]>
  actions(): Promise<Array<Record<string, unknown>>>
  rejected(): Promise<number>
  /** Push a `contextChanged` message from the shell, as the plugin does on app navigation. */
  push(init: FakeInit): Promise<void>
}

const AGENTS = [
  { fqn: 'E2E_DB.AGENTS.ERP_AGENT', displayName: 'ERP Agent', description: 'Orders and purchasing' },
  { fqn: 'E2E_DB.AGENTS.OPS_AGENT', displayName: 'Ops Agent', description: 'Service health' },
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
    throw new Error('packages/sap/dist-harness is missing; run `npm run build:sap:harness` first')
  }
}

function parentHtml(cfg: unknown, query: string): string {
  return `<!doctype html><meta charset="utf-8"><title>fake sap launchpad page</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe id="spa" title="Snowflake Agents" src="${EDGE_ORIGIN}/embed/?${query}"></iframe>
<script>window.__cfg = ${JSON.stringify(cfg).replace(/</g, '\\u003c')};(${bridgeScript.toString()})()</script>`
}

export async function installHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  requireHarnessBuild()
  const mode = opts.mode ?? 'external-oauth'
  let runs = 0
  const sessions = new Set<string>()
  const calls: ApiCall[] = []
  const init: FakeInit = { ...DEFAULT_INIT, ...opts.init, settings: { ...DEFAULT_INIT.settings, ...opts.init?.settings } } as FakeInit
  const cfg = { init, jwt: opts.jwt === undefined ? HARNESS_JWT : opts.jwt, actionErrors: opts.actionErrors }
  const query = opts.query ?? `inst=${encodeURIComponent(PARENT_ORIGIN)}`

  const harness: Harness = {
    page,
    app: page.frameLocator('#spa'),
    calls,
    callsTo: (method, path) => calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path))),
    runBodies: () => calls.filter((c) => c.path === '/api/agent/run').map((c) => (c.body ?? {}) as Record<string, unknown>),
    bridgeCalls: () => page.evaluate(() => (window as any).__bridgeCalls as BridgeCall[]),
    actions: () => page.evaluate(() => (window as any).__actions as Array<Record<string, unknown>>),
    rejected: () => page.evaluate(() => (window as any).__rejected as number),
    push: (next) => page.evaluate((i) => (window as any).__push(i), next),
  }

  await page.route((url) => url.origin === PARENT_ORIGIN, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: parentHtml(cfg, query) }))

  await page.route((url) => url.origin === EDGE_ORIGIN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const { pathname } = url
    if (/^\/(api|session|oauth)\//.test(pathname)) {
      calls.push({ method: req.method(), path: pathname, body: bodyOf(req), headers: req.headers() })
      return api(route, req.method(), url)
    }
    // The edge serves the SPA under /embed/; client routes fall back to the shell.
    if (!pathname.startsWith('/embed/')) return route.fulfill({ status: 404, body: 'not found' })
    const rel = pathname === '/embed/' ? 'index.html' : decodeURIComponent(pathname.slice('/embed/'.length))
    let file = resolve(DIST, rel)
    if (!file.startsWith(DIST + sep)) return route.fulfill({ status: 404, body: 'not found' })
    if (!existsSync(file)) {
      if (/\.[a-z0-9]+$/i.test(rel)) return route.fulfill({ status: 404, body: 'not found' })
      file = resolve(DIST, 'index.html')
    }
    return route.fulfill({
      status: 200,
      headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' },
      body: readFileSync(file),
    })
  })

  const mintSession = (route: Route) => {
    const status = opts.sessionStatus ?? 200
    if (status !== 200) return json(route, { error: 'refused' }, status)
    const session = `harness-edge-session-${sessions.size + 1}`
    sessions.add(session)
    return json(route, { session, expiresIn: 300 })
  }

  async function api(route: Route, method: string, url: URL): Promise<void> {
    const p = url.pathname
    const body = bodyOf(route.request()) as Record<string, unknown> | undefined
    if (p === '/session/info') return json(route, { mode, perUserHistory: mode === 'external-oauth' })
    if (p === '/session/jwt') {
      if (mode !== 'external-oauth') return json(route, { error: 'Not available in this auth mode' }, 409)
      if (body?.token !== HARNESS_JWT || body?.parentOrigin !== PARENT_ORIGIN) return json(route, { error: 'Invalid token' }, 401)
      return mintSession(route)
    }
    if (p === '/session/service') {
      if (mode === 'external-oauth') return json(route, { error: 'Not available in this auth mode' }, 409)
      if (body?.parentOrigin !== PARENT_ORIGIN) return json(route, { error: 'Forbidden parent origin' }, 403)
      return mintSession(route)
    }
    if (p.startsWith('/session/') || p.startsWith('/oauth/')) return json(route, { error: 'Not available in this auth mode' }, 409)
    if (p !== '/api/config') {
      const presented = route.request().headers()['x-edge-session']
      if (!presented || !sessions.has(presented)) return json(route, { error: 'Unauthorized' }, 401)
    }
    if (p === '/api/config') {
      return json(route, {
        allowRecordContext: true,
        allowWriteback: true,
        writebackKinds: ALL_KINDS,
        ...opts.ceiling,
        authMode: mode,
        defaultAgentFqn: AGENTS[0].fqn,
      })
    }
    if (p === '/api/agents') return json(route, AGENTS)
    if (p === '/api/agents/sample-questions') return json(route, { questions: [] })
    if (p === '/api/agents/details') return json(route, { sampleQuestions: [], tools: [], dataSources: [], skills: [], mcpServers: [] })
    if (p === '/api/mcp/connections') return json(route, { coworkUrl: '', servers: [] })
    if (p === '/api/telemetry') return route.fulfill({ status: 204 })
    if (p === '/api/feedback') return json(route, { ok: true })
    if (p === '/api/generate-title') return json(route, { title: 'Harness chat' })
    if (p === '/api/threads/search') return json(route, { threads: [] })
    if (p === '/api/threads') {
      if (method === 'GET') return json(route, { threads: [] })
      const iso = new Date().toISOString()
      return json(route, { thread_id: 990_000_100 + runs, created_at: iso, updated_at: iso })
    }
    if (/^\/api\/threads\/\d+$/.test(p)) return json(route, { ok: true, messages: [] })
    if (p === '/api/agent/run') {
      runs += 1
      const r = typeof opts.reply === 'function' ? opts.reply(runs, body) : sseBody(opts.reply ?? 'Hello from the harness.')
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
  return app.getByTestId('lexical-composer-input').or(app.getByPlaceholder('Ask anything...')).or(app.getByLabel('Message')).first()
}

export async function harnessAsk(app: FrameLocator, text: string): Promise<void> {
  const box = harnessComposer(app)
  await box.click()
  await box.fill(text)
  await app.getByRole('button', { name: 'Send', exact: true }).click()
}
