import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { registerPortalGuard } from './portal.js'
import { baseConfig } from './test/config.js'
import { MemoryKv } from './state/memory.js'
import { createStateStore } from './state/store.js'

const SECRET = 's'.repeat(32)
const PORTAL = { keypair: { user: 'PORTAL_SVC', privateKeyPem: 'pem' }, agentFqn: 'DB.S.PORTAL' }
const who = (account: string) => ({ 'X-Agents-Session': SECRET, 'X-Jira-Portal': '1', 'X-Jira-Installation': 'inst', 'X-Jira-Account': account })

function setup(portal: typeof PORTAL | null = PORTAL) {
  const state = createStateStore(new MemoryKv())
  const app = new Hono()
  registerPortalGuard(app, { config: baseConfig({ sharedSecret: SECRET, ...(portal ? { portal } : {}) }), state })
  let nextId = 100
  app.post('/api/threads', (c) => c.json({ thread_id: nextId++ }))
  app.get('/api/threads', (c) => c.json({ threads: [{ thread_id: 100 }, { thread_id: 101 }, { thread_id: 5 }] }))
  app.get('/api/threads/:id', (c) => c.json({ id: c.req.param('id') }))
  app.post('/api/agent/run', async (c) => c.json({ ran: (await c.req.json()) as unknown }))
  app.get('/api/agents', (c) => c.json([]))
  app.get('/api/statements/:h', (c) => c.json({}))
  app.get('/api/mcp/connections', (c) => c.json([]))
  const req = (path: string, account: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...who(account), ...(init.headers as object) } })
  return { app, state, req }
}

describe('portal guard', () => {
  it("records a customer's threads and shows only those", async () => {
    const { req } = setup()
    await req('/api/threads', 'c1', { method: 'POST' })
    await req('/api/threads', 'c2', { method: 'POST' })
    expect(await (await req('/api/threads', 'c1')).json()).toEqual({ threads: [{ thread_id: 100 }] })
    expect(await (await req('/api/threads', 'c2')).json()).toEqual({ threads: [{ thread_id: 101 }] })
  })

  it("refuses another customer's thread on read and on run, and any other agent", async () => {
    const { req } = setup()
    await req('/api/threads', 'c1', { method: 'POST' })
    expect((await req('/api/threads/100', 'c1')).status).toBe(200)
    expect((await req('/api/threads/100', 'c2')).status).toBe(404)
    const run = (account: string, body: unknown) => req('/api/agent/run', account, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    expect((await run('c1', { agentFqn: 'DB.S.PORTAL', thread_id: 100 })).status).toBe(200)
    expect(await (await run('c1', { agentFqn: 'DB.S.PORTAL', thread_id: 100 })).json()).toEqual({ ran: { agentFqn: 'DB.S.PORTAL', thread_id: 100 } })
    expect((await run('c2', { agentFqn: 'DB.S.PORTAL', thread_id: 100 })).status).toBe(404)
    expect((await run('c1', { agentFqn: 'DB.S.OTHER' })).status).toBe(403)
    expect((await run('c1', { agentFqn: 'DB.S.PORTAL' })).status).toBe(200)
    expect((await req('/api/agent/run', 'c1', { method: 'POST', body: 'nope' })).status).toBe(400)
  })

  it('allows only the chat routes and needs the portal on, the edge secret and an account', async () => {
    const { req, app } = setup()
    expect((await req('/api/agents', 'c1')).status).toBe(200)
    expect((await req('/api/statements/abc', 'c1')).status).toBe(200)
    expect((await req('/api/mcp/connections', 'c1')).status).toBe(403)
    expect((await app.request('/api/agents', { headers: { ...who('c1'), 'X-Agents-Session': 'wrong' } })).status).toBe(401)
    expect((await app.request('/api/agents', { headers: { 'X-Agents-Session': SECRET, 'X-Jira-Portal': '1' } })).status).toBe(401)
    expect((await setup(null).req('/api/agents', 'c1')).status).toBe(401)
    expect((await app.request('/api/mcp/connections')).status).toBe(200)
  })
})
