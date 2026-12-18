// @vitest-environment node
// The Node entrypoint: env → config → (SQLite store in per-user modes) → Hono node server.
// `serve` is mocked so the test drives the real fetch handler without opening a port.
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fetch = (request: Request, bindings: { incoming: { socket: { remoteAddress?: string } } }) => Promise<Response>
const served = vi.hoisted(() => ({ opts: undefined as undefined | { port: number; hostname: string; fetch: Fetch }, close: vi.fn() }))
vi.mock('@hono/node-server', () => ({
  serve: (opts: typeof served.opts) => {
    served.opts = opts
    return { close: served.close }
  },
}))

let dist: string
let data: string
const base = () => ({
  PUBLIC_ORIGIN: 'https://edge.example',
  SPCS_BASE: 'https://spcs.example',
  SPCS_PAT: 'pat',
  EDGE_SESSION_SECRET: 'e'.repeat(32),
  SLACK_SIGNING_SECRET: 'sig',
  SLACK_SHARED_SECRET: 's'.repeat(32),
  SLACK_TEAM_ID: 'T0TEAM',
  SLACK_DIST_ROOT: dist,
  DATA_DIR: data,
  PORT: '9123',
  HOST: '127.0.0.1',
})

async function boot(env: Record<string, string | undefined>) {
  vi.resetModules()
  served.opts = undefined
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  await import('./server')
  return served.opts!
}

const sigListeners = () => ({ term: process.listeners('SIGTERM').length, int: process.listeners('SIGINT').length })
let before: ReturnType<typeof sigListeners>

beforeEach(async () => {
  dist = await mkdtemp(join(tmpdir(), 'slack-edge-dist-'))
  await writeFile(join(dist, 'index.html'), '<html>spa</html>')
  data = join(await mkdtemp(join(tmpdir(), 'slack-edge-data-')), 'db')
  before = sigListeners()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(process, 'umask').mockImplementation(() => 0o022)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  // Drop the shutdown handlers each boot adds.
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    const ls = process.listeners(sig)
    for (const l of ls.slice(sig === 'SIGTERM' ? before.term : before.int)) process.off(sig, l)
  }
})

describe('node server entrypoint', () => {
  it('binds the configured host and port and serves /healthz and the SPA from SLACK_DIST_ROOT', async () => {
    const s = await boot({ ...base(), SLACK_AUTH_MODE: 'pat' })
    expect(s).toMatchObject({ port: 9123, hostname: '127.0.0.1' })
    const bindings = { incoming: { socket: { remoteAddress: '127.0.0.1' } } }
    const health = await s.fetch(new Request('https://edge.example/healthz'), bindings)
    expect(await health.text()).toBe('ok')
    const page = await s.fetch(new Request('https://edge.example/'), bindings)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('spa')
    expect(process.umask).toHaveBeenCalledWith(0o077)
  })

  it('a service mode opens no account-link store', async () => {
    await boot({ ...base(), SLACK_AUTH_MODE: 'pat' })
    expect(existsSync(data)).toBe(false)
  })

  it('a per-user mode opens the SQLite store in DATA_DIR', async () => {
    await boot({ ...base(), SLACK_AUTH_MODE: 'snowflake-oauth', BOT_LINK_SECRET: 'l'.repeat(32) })
    expect(existsSync(join(data, 'account-links.sqlite'))).toBe(true)
  })

  it('tolerates a request with no socket bindings', async () => {
    const s = await boot({ ...base(), SLACK_AUTH_MODE: 'pat' })
    const r = await s.fetch(new Request('https://edge.example/healthz'), undefined as never)
    expect(r.status).toBe(200)
  })

  it('refuses to boot on bad config before serving', async () => {
    await expect(boot({ ...base(), SLACK_TEAM_ID: undefined })).rejects.toThrow('SLACK_TEAM_ID')
    expect(served.opts).toBeUndefined()
    await expect(boot({ ...base(), SLACK_AUTH_MODE: 'snowflake-oauth', BOT_LINK_SECRET: undefined })).rejects.toThrow('BOT_LINK_SECRET')
    expect(served.opts).toBeUndefined()
  })

  it('SIGTERM closes the server', async () => {
    await boot({ ...base(), SLACK_AUTH_MODE: 'pat' })
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => ({ unref() {} })) as never)
    process.listeners('SIGTERM').at(-1)!('SIGTERM')
    expect(served.close).toHaveBeenCalled()
  })
})
