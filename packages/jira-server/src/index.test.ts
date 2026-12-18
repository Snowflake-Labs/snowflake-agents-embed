import { describe, it, expect } from 'vitest'
import { buildApp } from './index.js'
import { baseConfig } from './test/config.js'

const PRESENT: Array<[string, string]> = [
  ['GET', '/healthz'], ['GET', '/api/config'], ['GET', '/api/agents'], ['POST', '/api/agent/run'],
  ['GET', '/api/threads'], ['POST', '/api/threads'], ['DELETE', '/api/threads/123'], ['POST', '/api/feedback'],
]
const ABSENT: Array<[string, string]> = [
  ['POST', '/api/agent/aggregate'], ['POST', '/api/bot/messages'], ['POST', '/api/token/exchange'], ['GET', '/oauth/start'],
]

describe('jira-server route table', () => {
  const app = buildApp(baseConfig())
  it.each(PRESENT)('serves %s %s', async (method, path) => {
    expect((await app.request(path, { method })).status).not.toBe(404)
  })
  it.each(ABSENT)('does not serve %s %s', async (method, path) => {
    expect((await app.request(path, { method })).status).toBe(404)
  })
  it('exposes the admin ceiling on /api/config', async () => {
    const a = buildApp(baseConfig({
      authMode: 'local-pat', serviceToken: 'p',
      hostPublicConfig: { allowWriteback: false, authMode: 'local-pat' },
    }))
    const res = await a.request('/api/config')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ allowWriteback: false, authMode: 'local-pat' })
  })
})

describe('jira-server bot route', () => {
  it('serves POST /api/jira/events behind the edge secret', async () => {
    const app = buildApp(baseConfig({ sharedSecret: 's'.repeat(32) }))
    expect((await app.request('/api/jira/events', { method: 'POST' })).status).toBe(401)
  })
})
