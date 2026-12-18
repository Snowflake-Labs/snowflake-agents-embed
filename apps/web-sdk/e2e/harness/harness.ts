// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * T1 harness: the real production build of the SPA (packages/web-sdk/dist) served at a fake edge origin
 * under /embed/, framed by the real UMD SDK (packages/web-sdk-client/dist/sdk.js) on a fake embedder page
 * at a different origin. Every /session and /api call is answered in-process. No secrets, no servers.
 * Build with `npm run build:web-sdk:harness`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { expect, type FrameLocator, type Page, type Request, type Route } from '@playwright/test'
import { embedderScript, type EmbedderConfig } from './fakeEmbedder.js'
import { sseBody } from './sse.js'

/** localhost keeps crypto.subtle available (secure context); the two ports are two origins. */
export const SPA_ORIGIN = 'http://localhost:4189'
export const PARENT_ORIGIN = 'http://localhost:4191'
export const HARNESS_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2ln'
export const HARNESS_JWT_2 = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZGEiLCJuIjoyfQ.c2ln'
const DIST = resolve(process.cwd(), 'packages/web-sdk/dist')
const SDK = resolve(process.cwd(), 'packages/web-sdk-client/dist/sdk.js')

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

export interface HarnessAgent { fqn: string; displayName: string; description?: string }
export interface HarnessThread { thread_id: number; thread_name?: string; created_at?: string; updated_at?: string }

export interface HarnessOptions {
  /** Edge auth mode reported by /session/info (default embedder-jwt). */
  mode?: 'embedder-jwt' | 'oidc' | 'keypair-service' | 'pat' | 'local-pat'
  /** Mount options other than callbacks. */
  mount?: Record<string, unknown>
  /** getToken replies (default [HARNESS_JWT]); see EmbedderConfig.tokens. */
  tokens?: EmbedderConfig['tokens']
  actionErrors?: Record<string, string>
  /** Parent origins the fake edge mints for (default [PARENT_ORIGIN]). */
  allowedParents?: string[]
  /** Tokens the fake edge accepts (default both harness JWTs). */
  validTokens?: string[]
  /** The server action ceiling (default setFilter, navigate, openUrl, custom:open-order). */
  ceiling?: string[]
  allowPageContext?: boolean
  agents?: HarnessAgent[]
  threads?: HarnessThread[]
  /** /api/agent/run reply: plain text or a function returning a raw SSE body or {status, body}. */
  reply?: string | ((n: number, body: Record<string, unknown> | undefined) => string | { status: number; body: string })
}

export interface ApiCall { method: string; path: string; body: unknown; headers: Record<string, string> }

export interface Harness {
  page: Page
  /** The SPA inside the embedder page. */
  app: FrameLocator
  calls: ApiCall[]
  callsTo(method: string, path: string | RegExp): ApiCall[]
  runBodies(): Array<Record<string, unknown>>
  /** Drops every minted session, so the next call answers 401. */
  expireSessions(): void
  tokenCalls(): Promise<number>
  /** Actions the page's onAction received. */
  actions(): Promise<Array<Record<string, unknown>>>
  events(): Promise<Array<{ name: string; detail: unknown }>>
}

export const DEFAULT_AGENTS: HarnessAgent[] = [
  { fqn: 'E2E_DB.AGENTS.SALES_AGENT', displayName: 'Sales Agent', description: 'Superstore sales' },
  { fqn: 'E2E_DB.AGENTS.OPS_AGENT', displayName: 'Ops Agent', description: 'Shipping and returns' },
]

export const DEFAULT_CEILING = ['setFilter', 'navigate', 'openUrl', 'custom:open-order']

function bodyOf(req: Request): unknown {
  const raw = req.postData()
  if (!raw) return undefined
  try { return JSON.parse(raw) } catch { return raw }
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

export function requireHarnessBuild(): void {
  if (!existsSync(resolve(DIST, 'index.html')) || !existsSync(SDK)) {
    throw new Error('packages/web-sdk/dist or packages/web-sdk-client/dist/sdk.js is missing; run `npm run build:web-sdk:harness` first')
  }
}

function embedderHtml(cfg: EmbedderConfig): string {
  return `<!doctype html><meta charset="utf-8"><title>fake embedder</title>
<style>html,body{margin:0;height:100%}#chat{height:100%}</style>
<div id="chat"></div>
<script src="/sdk.js"></script>
<script>window.__cfg = ${JSON.stringify(cfg).replace(/</g, '\\u003c')};(${embedderScript.toString()})()</script>`
}

function serveFile(route: Route, root: string, rel: string) {
  const file = resolve(root, rel)
  if (!file.startsWith(root + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: 'not found' })
  return route.fulfill({
    status: 200,
    headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' },
    body: readFileSync(file),
  })
}

export async function installHarness(page: Page, opts: HarnessOptions = {}): Promise<Harness> {
  requireHarnessBuild()
  const mode = opts.mode ?? 'embedder-jwt'
  const agents = opts.agents ?? DEFAULT_AGENTS
  const threads: HarnessThread[] = (opts.threads ?? []).map((t) => ({ ...t }))
  const allowedParents = opts.allowedParents ?? [PARENT_ORIGIN]
  const validTokens = opts.validTokens ?? [HARNESS_JWT, HARNESS_JWT_2]
  let nextThreadId = 990_000_100
  let runs = 0
  let minted = 0
  const sessions = new Set<string>()
  const calls: ApiCall[] = []
  const cfg: EmbedderConfig = {
    edgeUrl: SPA_ORIGIN,
    mount: { allowedActions: ['setFilter'], ...opts.mount },
    tokens: opts.tokens ?? [HARNESS_JWT],
    actionErrors: opts.actionErrors,
  }
  const read = <T>(key: string) => page.evaluate((k) => (window as any)[k] as T, key)

  const harness: Harness = {
    page,
    app: page.frameLocator('#chat iframe'),
    calls,
    callsTo: (method, path) => calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path))),
    runBodies: () => calls.filter((c) => c.path === '/api/agent/run').map((c) => (c.body ?? {}) as Record<string, unknown>),
    expireSessions: () => sessions.clear(),
    tokenCalls: () => read<number>('__tokenCalls'),
    actions: () => read<Array<Record<string, unknown>>>('__actions'),
    events: () => read<Array<{ name: string; detail: unknown }>>('__events'),
  }

  await page.route((url) => url.origin === PARENT_ORIGIN, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/sdk.js') return serveFile(route, resolve(SDK, '..'), 'sdk.js')
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: embedderHtml(cfg) })
  })

  await page.route((url) => url.origin === SPA_ORIGIN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const { pathname } = url
    const method = req.method()
    if (/^\/(api|session)\//.test(pathname)) {
      calls.push({ method, path: pathname, body: bodyOf(req), headers: req.headers() })
      return api(route, method, url)
    }
    if (pathname === '/embed/') return serveFile(route, DIST, 'index.html')
    if (pathname.startsWith('/embed/')) return serveFile(route, DIST, decodeURIComponent(pathname.slice('/embed/'.length)))
    return route.fulfill({ status: 404, body: 'not found' })
  })

  function mint(route: Route, parentOrigin: unknown) {
    if (typeof parentOrigin !== 'string' || !allowedParents.includes(parentOrigin)) {
      return json(route, { error: 'Forbidden parent origin' }, 403)
    }
    minted += 1
    const session = `harness-edge-session-${minted}`
    sessions.add(session)
    return json(route, { session, expiresIn: 900 })
  }

  async function api(route: Route, method: string, url: URL): Promise<void> {
    const p = url.pathname
    const body = bodyOf(route.request()) as Record<string, unknown> | undefined
    if (p === '/session/info') return json(route, { mode, perUserHistory: mode === 'embedder-jwt' || mode === 'oidc' })
    if (p === '/session/jwt' || p === '/session/oidc') {
      if ((p === '/session/jwt') !== (mode === 'embedder-jwt') || (p === '/session/oidc') !== (mode === 'oidc')) {
        return json(route, { error: 'Not available in this auth mode' }, 409)
      }
      if (typeof body?.token !== 'string' || !validTokens.includes(body.token)) return json(route, { error: 'Invalid token' }, 401)
      return mint(route, body.parentOrigin)
    }
    if (p === '/session/service') {
      if (mode === 'embedder-jwt' || mode === 'oidc') return json(route, { error: 'Not available in this auth mode' }, 409)
      return mint(route, body?.parentOrigin)
    }
    if (p !== '/api/config') {
      const presented = route.request().headers()['x-edge-session']
      if (!presented || !sessions.has(presented)) return json(route, { error: 'Unauthorized' }, 401)
    }
    if (p === '/api/config') {
      const ceiling = opts.ceiling ?? DEFAULT_CEILING
      return json(route, {
        authMode: mode,
        actionCeiling: ceiling,
        allowWriteback: ceiling.length > 0,
        writebackKinds: ceiling,
        allowPageContext: opts.allowPageContext ?? true,
        perUserHistory: mode === 'embedder-jwt' || mode === 'oidc',
        defaultAgentFqn: agents[0]?.fqn ?? '',
      })
    }
    if (p === '/api/agents') return json(route, agents)
    if (p === '/api/agents/sample-questions') return json(route, { questions: [] })
    if (p === '/api/agents/details') return json(route, { sampleQuestions: [], tools: [], dataSources: [], skills: [], mcpServers: [] })
    if (p === '/api/mcp/connections') return json(route, { coworkUrl: '', servers: [] })
    if (p === '/api/telemetry') return route.fulfill({ status: 204 })
    if (p === '/api/feedback') return json(route, { ok: true })
    if (p === '/api/generate-title') return json(route, { title: 'Harness chat' })
    if (p === '/api/threads/search') return json(route, { threads: [] })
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
      if (method === 'DELETE') return json(route, { ok: true })
      if (method === 'POST') return json(route, { ok: true })
      return json(route, { thread_id: id, thread_name: threads.find((x) => x.thread_id === id)?.thread_name, messages: [] })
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

/** Install mocks, load the embedder page and wait until the composer is usable. */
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

export async function waitDone(app: FrameLocator): Promise<void> {
  await expect(app.locator('.turn-assistant').last()).toHaveClass(/turn-status-done/, { timeout: 15_000 })
}
