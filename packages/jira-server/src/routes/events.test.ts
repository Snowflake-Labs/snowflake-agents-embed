import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { EVENTS_PATH, registerJiraEvents, validApiBase } from './events.js'
import { baseConfig } from '../test/config.js'
import { MemoryKv } from '../state/memory.js'
import { createStateStore } from '../state/store.js'

const SECRET = 's'.repeat(32)
const HEADERS = {
  'X-Agents-Session': SECRET, 'X-Jira-Installation': 'inst', 'X-Jira-Api-Base': 'https://api.atlassian.com/ex/jira/c', 'X-Jira-App-Token': 'app',
  'X-Jira-Account': 'u1', 'X-Jira-Issue': 'SAM1-7', 'X-Jira-Comment': '10001', 'X-User-Access-Token': 'a.b.c',
}

function setup() {
  const app = new Hono()
  const runTurn = vi.fn(async () => {})
  const jobs: (() => Promise<void>)[] = []
  registerJiraEvents(app, { config: baseConfig({ sharedSecret: SECRET }), state: createStateStore(new MemoryKv()), runTurn, schedule: (w) => jobs.push(w) })
  const post = (headers: Record<string, string>) => app.request(EVENTS_PATH, { method: 'POST', headers, body: '{}' })
  return { post, runTurn, run: () => Promise.all(jobs.splice(0).map((j) => j())) }
}

describe('POST /api/jira/events', () => {
  it('acks at once and runs the turn once per comment', async () => {
    const { post, runTurn, run } = setup()
    expect((await post(HEADERS)).status).toBe(200)
    expect((await post(HEADERS)).status).toBe(200)
    await run()
    expect(runTurn).toHaveBeenCalledTimes(1)
    expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'u1', issueKey: 'SAM1-7', userToken: 'a.b.c', identityFailure: undefined }))
  })
  it('needs the edge secret and every identity header', async () => {
    const { post, runTurn, run } = setup()
    expect((await post({ ...HEADERS, 'X-Agents-Session': 'wrong' })).status).toBe(401)
    expect((await post({ ...HEADERS, 'X-Jira-Account': '' })).status).toBe(400)
    expect((await post({ ...HEADERS, 'X-Jira-Api-Base': 'https://evil.example/ex' })).status).toBe(400)
    await run()
    expect(runTurn).not.toHaveBeenCalled()
  })
})

describe('validApiBase', () => {
  it('is Atlassian over https, or loopback only when allowed', () => {
    expect(validApiBase('https://api.atlassian.com/ex/jira/c', false)).toBe(true)
    expect(validApiBase('http://api.atlassian.com/ex', false)).toBe(false)
    expect(validApiBase('http://127.0.0.1:9/ex', false)).toBe(false)
    expect(validApiBase('http://127.0.0.1:9/ex', true)).toBe(true)
    expect(validApiBase('not a url', true)).toBe(false)
    expect(validApiBase(undefined, true)).toBe(false)
  })
})
