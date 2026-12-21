/**
 * edge-local stack: a stub SPCS upstream (node:http, in the test process) and the real Node edge
 * (`packages/tableau-edge/src/node/server.ts` via tsx) in front of it. Dummy secrets only.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const STUB_PAT = 'stub-spcs-pat-not-a-secret'
export const STUB_SHARED_SECRET = 'stub-shared-secret-0000000000000000'
export const STUB_EDGE_SECRET = 'stub-edge-session-secret-00000000000000000000'
/** Sids the stub broker knows: done, still pending; anything else is unknown (404). */
export const DONE_SID = 'done-sid-0000000000000000000000000000'
export const PENDING_SID = 'pending-sid-00000000000000000000000000'
export const ALLOWED = 'https://e2e.online.tableau.com'
export const OUTSIDE_SECRET = 'OUTSIDE-THE-DIST-ROOT'
export const SSE_GAP_MS = 250

export interface Seen { method: string; path: string; headers: Record<string, string>; body: string }

export interface Upstream { base: string; seen: Seen[]; close(): Promise<void> }

const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let s = ''
    req.on('data', (c) => { s += c })
    req.on('end', () => ok(s))
  })

/** Records every request; a few paths have scripted replies, everything else echoes. */
export async function startUpstream(): Promise<Upstream> {
  const seen: Seen[] = []
  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req)
    const path = req.url ?? '/'
    seen.push({ method: req.method ?? '', path, headers: req.headers as Record<string, string>, body })
    const p = path.split('?')[0]
    if (p === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' })
      for (let i = 0; i < 4; i++) {
        res.write(`event: ping\ndata: {"n":${i}}\n\n`)
        await new Promise((r) => setTimeout(r, SSE_GAP_MS))
      }
      return res.end('event: done\ndata: {}\n\n')
    }
    if (p === '/api/redirect') {
      res.writeHead(302, { location: 'https://elsewhere.example/' })
      return res.end()
    }
    if (p === '/oauth/start') {
      res.writeHead(302, {
        location: 'https://acct.snowflakecomputing.com/oauth/authorize?x=1',
        'set-cookie': ['agents_oauth_bind=bind123; Path=/oauth; HttpOnly; Secure', 'tracker=nope; Path=/'],
      })
      return res.end()
    }
    if (p === '/oauth/poll' && body.startsWith('{')) {
      const sid = (JSON.parse(body) as { sid?: string }).sid
      if (sid === DONE_SID) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"done":true,"expiresIn":600}')
      if (sid === PENDING_SID) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"done":false}')
      return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"unknown"}')
    }
    if (p === '/oauth/callback') {
      res.writeHead(302, { location: 'http://insecure.example/' })
      return res.end()
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      'x-request-id': 'upstream-req-1',
      'set-cookie': 'upstream=leak',
      'x-internal-debug': 'leak',
      server: 'stub',
    })
    res.end(JSON.stringify({ ok: true, path }))
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const { port } = server.address() as AddressInfo
  return {
    base: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((ok) => server.close(() => ok())),
  }
}

/** A dist root with a page, an asset, a file next to (outside) the root and a symlink escaping it. */
export function makeDistRoot(): { root: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'tableau-edge-e2e-'))
  const root = join(dir, 'dist')
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>edge-local index</title>')
  writeFileSync(join(root, 'config.html'), '<!doctype html><title>edge-local config</title>')
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log("edge-local")')
  writeFileSync(join(dir, 'secret.txt'), OUTSIDE_SECRET)
  symlinkSync(join(dir, 'secret.txt'), join(root, 'escape.txt'))
  return { root, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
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
const SERVER = resolve(process.cwd(), 'packages/tableau-edge/src/node/server.ts')

/** Run the edge process with `env` (no inherited secrets) and wait for /healthz. */
export async function startEdge(env: Record<string, string>): Promise<Edge> {
  const port = await freePort()
  const origin = `http://localhost:${port}`
  const child: ChildProcess = spawn(TSX, [SERVER], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PUBLIC_ORIGIN: origin, PORT: String(port), HOST: '127.0.0.1', ...env },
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
