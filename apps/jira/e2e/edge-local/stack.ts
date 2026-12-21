/**
 * edge-local stack: a stub SPCS upstream and a stub Jira REST API (node:http, in the test process), a
 * loopback JWKS standing in for Forge (packages/jira-edge/src/test-helpers.ts), and the real Node edge
 * (`packages/jira-edge/src/node/server.ts` via tsx) in front of them. Dummy secrets only.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const STUB_PAT = 'stub-spcs-pat-not-a-secret'
export const STUB_SHARED_SECRET = 'stub-jira-shared-secret-000000000000000'
export const STUB_EDGE_SECRET = 'stub-edge-session-secret-00000000000000000000'
export const OAUTH_ISSUER = 'https://agents-embed-jira.example.workers.dev'
export const OAUTH_AUDIENCE = 'https://acct.snowflakecomputing.com'
export const OAUTH_ROLE = 'JIRA_AGENT_USER'
export const OAUTH_KID = 'jira-e2e-1'

/** Bearer tokens the stub Jira knows. Forge would mint them; here they are labels. */
export const USER_TOKEN = 'stub-forge-user-token'
export const HIDDEN_TOKEN = 'stub-forge-user-token-hidden'
export const OTHER_TOKEN = 'stub-forge-user-token-other'
export const APP_TOKEN = 'stub-forge-app-token'
export const APP_ACCOUNT = '557058:app-e2e'
export const USER_EMAIL = 'ada@example.com'

export interface Seen { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string }

export interface Stub { base: string; seen: Seen[]; close(): Promise<void> }

const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let s = ''
    req.on('data', (c) => { s += c })
    req.on('end', () => ok(s))
  })

async function listen(server: Server): Promise<string> {
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const closer = (server: Server) => () => new Promise<void>((ok) => server.close(() => ok()))

/** SPCS: records every request and answers 200 JSON. */
export async function startUpstream(): Promise<Stub> {
  const seen: Seen[] = []
  const server = createServer(async (req, res) => {
    const body = await readBody(req)
    const path = req.url ?? '/'
    seen.push({ method: req.method ?? '', path, headers: req.headers, body })
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'upstream=leak', server: 'stub' })
    res.end(JSON.stringify({ ok: true, path }))
  })
  return { base: await listen(server), seen, close: closer(server) }
}

export interface JiraStub extends Stub {
  /** Comment authors as Jira reports them, keyed "ISSUE/commentId". */
  comments: Map<string, string>
  /** Emails the app may see, keyed by accountId ('' = hidden). */
  emails: Map<string, string>
}

/**
 * Jira REST as the FIT's app.apiBaseUrl (a loopback base is honoured only by the test issuer). /myself
 * answers per bearer: a user token names `accounts[token]`; the app token names APP_ACCOUNT.
 */
export async function startJira(accounts: Record<string, { accountId: string; emailAddress: string }>): Promise<JiraStub> {
  const seen: Seen[] = []
  const comments = new Map<string, string>()
  const emails = new Map<string, string>()
  const server = createServer(async (req, res) => {
    const body = await readBody(req)
    const url = new URL(req.url ?? '/', 'http://stub')
    seen.push({ method: req.method ?? '', path: url.pathname + url.search, headers: req.headers, body })
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? ''
    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(payload === undefined ? '' : JSON.stringify(payload))
    }
    if (url.pathname === '/rest/api/3/myself') {
      if (bearer === APP_TOKEN) return send(200, { accountId: APP_ACCOUNT, accountType: 'app' })
      const me = accounts[bearer]
      return me ? send(200, { ...me, displayName: 'Ada Admin' }) : send(401, { errorMessages: ['bad token'] })
    }
    if (bearer !== APP_TOKEN) return send(401, { errorMessages: ['app token required'] })
    const c = /^\/rest\/api\/3\/issue\/([^/]+)\/comment\/([^/]+)$/.exec(url.pathname)
    if (c) {
      const author = comments.get(`${decodeURIComponent(c[1])}/${decodeURIComponent(c[2])}`)
      return author ? send(200, { id: c[2], author: { accountId: author, accountType: author === APP_ACCOUNT ? 'app' : 'atlassian' } }) : send(404, { errorMessages: ['no comment'] })
    }
    if (url.pathname === '/rest/api/3/user') {
      const id = url.searchParams.get('accountId') ?? ''
      return emails.has(id) ? send(200, { accountId: id, emailAddress: emails.get(id) || undefined }) : send(404)
    }
    send(404, { errorMessages: ['stub: no route'] })
  })
  return { base: await listen(server), seen, comments, emails, close: closer(server) }
}

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  const { port } = s.address() as AddressInfo
  await new Promise((ok) => s.close(ok))
  return port
}

export interface Edge { origin: string; output: () => string; stop(): Promise<void> }

const TSX = resolve(process.cwd(), 'node_modules/.bin/tsx')
const SERVER = resolve(process.cwd(), 'packages/jira-edge/src/node/server.ts')

/** Run the edge process with `env` (no inherited secrets) and wait for /healthz. */
export async function startEdge(env: Record<string, string>): Promise<Edge> {
  const port = await freePort()
  const origin = `http://localhost:${port}`
  const empty = mkdtempSync(join(tmpdir(), 'jira-edge-e2e-'))
  const child: ChildProcess = spawn(TSX, [SERVER], {
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PUBLIC_ORIGIN: origin, PORT: String(port), HOST: '127.0.0.1',
      JIRA_EDGE_EMPTY_ROOT: empty, ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout?.on('data', (d) => { out += d })
  child.stderr?.on('data', (d) => { out += d })
  const cleanup = () => rmSync(empty, { recursive: true, force: true })
  const deadline = Date.now() + 20_000
  for (;;) {
    if (child.exitCode !== null) { cleanup(); throw new Error(`edge exited ${child.exitCode}:\n${out}`) }
    try {
      if ((await fetch(`${origin}/healthz`)).ok) break
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) { child.kill('SIGKILL'); cleanup(); throw new Error(`edge did not start:\n${out}`) }
    await new Promise((r) => setTimeout(r, 150))
  }
  return {
    origin,
    output: () => out,
    stop: () => new Promise((ok) => {
      const done = () => { cleanup(); ok() }
      if (child.exitCode !== null) return done()
      child.once('exit', done)
      child.kill('SIGTERM')
    }),
  }
}

/** Run the edge with a config it must refuse; resolves with the exit code and output. */
export function bootFailure(env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  return new Promise((ok) => {
    const child = spawn(TSX, [SERVER], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PORT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const t = setTimeout(() => child.kill('SIGKILL'), 15_000)
    child.on('exit', (code) => { clearTimeout(t); ok({ code, output: out }) })
  })
}
