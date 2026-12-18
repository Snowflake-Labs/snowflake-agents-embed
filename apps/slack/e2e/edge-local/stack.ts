/**
 * edge-local stack: a stub SPCS upstream (node:http, in the test process) and the real Node edge
 * (`packages/slack-edge/src/node/server.ts` via tsx) in front of it. Dummy secrets only.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const STUB_PAT = 'stub-spcs-pat-not-a-secret'
export const STUB_SHARED_SECRET = 'stub-shared-secret-0000000000000000'
export const STUB_EDGE_SECRET = 'stub-edge-session-secret-00000000000000000000'
export const STUB_SIGNING_SECRET = 'stub-signing-secret-000000000000'
export const TEAM = 'T1E2E'
export const ALLOWED = 'https://e2e.slack-spa.example.com'

export interface Seen { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string }
export interface Upstream { base: string; seen: Seen[]; close(): Promise<void> }

const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let s = ''
    req.on('data', (c) => { s += c })
    req.on('end', () => ok(s))
  })

/** Records every request and answers 200 JSON. */
export async function startUpstream(): Promise<Upstream> {
  const seen: Seen[] = []
  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req)
    const path = req.url ?? '/'
    seen.push({ method: req.method ?? '', path, headers: req.headers, body })
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'upstream=leak', server: 'stub' })
    res.end(JSON.stringify({ ok: true, path }))
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const { port } = server.address() as AddressInfo
  return { base: `http://127.0.0.1:${port}`, seen, close: () => new Promise((ok) => server.close(() => ok())) }
}

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  const { port } = s.address() as AddressInfo
  await new Promise((ok) => s.close(ok))
  return port
}

/** A dist dir with a placeholder index.html, so the edge boots without a SPA build. */
export function stubDist(): string {
  const dir = mkdtempSync(join(tmpdir(), 'slack-edge-dist-'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>stub</title>')
  return dir
}

/** Slack's v0 request signature over `body`, as the Events API sends it. */
export function slackSign(body: string, secret = STUB_SIGNING_SECRET, ts = Math.floor(Date.now() / 1000)): Record<string, string> {
  const sig = createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')
  return { 'X-Slack-Signature': `v0=${sig}`, 'X-Slack-Request-Timestamp': String(ts) }
}

export interface Edge { origin: string; output: () => string; stop(): Promise<void> }

const TSX = resolve(process.cwd(), 'node_modules/.bin/tsx')
const SERVER = resolve(process.cwd(), 'packages/slack-edge/src/node/server.ts')

/** Run the edge process with `env` (no inherited secrets) and wait for /healthz. */
export async function startEdge(env: Record<string, string>): Promise<Edge> {
  const port = await freePort()
  const origin = `http://localhost:${port}`
  const child: ChildProcess = spawn(TSX, [SERVER], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', DATA_DIR: mkdtempSync(join(tmpdir(), 'slack-edge-data-')), PUBLIC_ORIGIN: origin, PORT: String(port), HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout?.on('data', (d) => { out += d })
  child.stderr?.on('data', (d) => { out += d })
  const deadline = Date.now() + 20_000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`edge exited ${child.exitCode}:\n${out}`)
    try {
      if ((await fetch(`${origin}/healthz`)).ok) break
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error(`edge did not start:\n${out}`) }
    await new Promise((r) => setTimeout(r, 150))
  }
  return {
    origin,
    output: () => out,
    stop: () => new Promise((ok) => {
      if (child.exitCode !== null) return ok()
      child.once('exit', () => ok())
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
