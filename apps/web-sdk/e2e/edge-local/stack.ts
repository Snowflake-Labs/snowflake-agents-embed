// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
/**
 * edge-local stack: a stub SPCS upstream (node:http, in the test process) and the real Node edge
 * (`packages/web-sdk-edge/src/node/server.ts` via tsx) in front of it, serving the real SPA and SDK
 * builds from a temp asset directory. Dummy secrets only.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const STUB_PAT = 'stub-spcs-pat-not-a-secret'
export const STUB_SHARED_SECRET = 'stub-shared-secret-0000000000000000'
export const STUB_EDGE_SECRET = 'stub-edge-session-secret-00000000000000000000'
export const ALLOWED = 'https://portal.example.com'

export interface Seen { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string }
export interface Upstream { base: string; seen: Seen[]; close(): Promise<void> }

const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let s = ''
    req.on('data', (c) => { s += c })
    req.on('end', () => ok(s))
  })

/** Enough of the SPCS API for the SPA to boot to a usable composer. */
function stubReply(path: string): unknown {
  const p = path.split('?')[0]
  if (p === '/api/config') {
    return {
      authMode: 'embedder-jwt', actionCeiling: ['setFilter'], allowWriteback: true, writebackKinds: ['setFilter'],
      allowPageContext: true, perUserHistory: true, defaultAgentFqn: 'E2E_DB.AGENTS.SALES_AGENT',
    }
  }
  if (p === '/api/agents') return [{ fqn: 'E2E_DB.AGENTS.SALES_AGENT', displayName: 'Sales Agent' }]
  if (p === '/api/agents/details') return { sampleQuestions: [], tools: [], dataSources: [], skills: [], mcpServers: [] }
  if (p === '/api/agents/sample-questions') return { questions: [] }
  if (p === '/api/mcp/connections') return { coworkUrl: '', servers: [] }
  if (p === '/api/threads' || p === '/api/threads/search') return { threads: [] }
  return { ok: true, path }
}

/** Records every request and answers 200 JSON. */
export async function startUpstream(): Promise<Upstream> {
  const seen: Seen[] = []
  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req)
    const path = req.url ?? '/'
    seen.push({ method: req.method ?? '', path, headers: req.headers, body })
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'upstream=leak', server: 'stub' })
    res.end(JSON.stringify(stubReply(path)))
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

const TSX = resolve(process.cwd(), 'node_modules/.bin/tsx')
const SERVER = resolve(process.cwd(), 'packages/web-sdk-edge/src/node/server.ts')
const SPA_DIST = resolve(process.cwd(), 'packages/web-sdk/dist')
const SDK_DIST = resolve(process.cwd(), 'packages/web-sdk-client/dist')

/** The layout scripts/assemble-assets.mjs writes, in a temp dir so the test never touches dist/. */
export function assembleAssets(): { dir: string; cleanup(): void } {
  if (!existsSync(join(SPA_DIST, 'index.html')) || !existsSync(join(SDK_DIST, 'sdk.js'))) {
    throw new Error('packages/web-sdk/dist or packages/web-sdk-client/dist/sdk.js is missing; run `npm run build:web-sdk:harness` first')
  }
  const dir = mkdtempSync(join(tmpdir(), 'web-sdk-edge-'))
  cpSync(SPA_DIST, join(dir, 'embed'), { recursive: true })
  for (const f of ['sdk.js', 'sdk.mjs']) if (existsSync(join(SDK_DIST, f))) cpSync(join(SDK_DIST, f), join(dir, f))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

export interface Edge { origin: string; output: () => string; stop(): Promise<void> }

const baseEnv = () => ({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' })

/** Run the edge process with `env` (no inherited secrets) and wait for /healthz. */
export async function startEdge(env: Record<string, string>): Promise<Edge> {
  const port = await freePort()
  const origin = `http://localhost:${port}`
  const child: ChildProcess = spawn(TSX, [SERVER], {
    env: { ...baseEnv(), PUBLIC_ORIGIN: origin, PORT: String(port), HOST: '127.0.0.1', ...env },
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
    const child = spawn(TSX, [SERVER], { env: { ...baseEnv(), PORT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const t = setTimeout(() => child.kill('SIGKILL'), 15_000)
    child.on('exit', (code) => { clearTimeout(t); ok({ code, output: out }) })
  })
}
