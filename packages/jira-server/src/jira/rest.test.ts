import { describe, expect, it, vi } from 'vitest'
import { createJiraClient, JiraApiError, parseSettings } from './rest.js'

const BASE = 'https://api.atlassian.com/ex/jira/cloud'

function client(reply: (url: string, init: RequestInit) => Response) {
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => reply(String(url), init ?? {}))
  return { jira: createJiraClient(`${BASE}/`, 'app-token', fetchImpl), fetchImpl }
}

describe('createJiraClient', () => {
  it('sends the app token and reads a comment without the app mention', async () => {
    const { jira, fetchImpl } = client(() => Response.json({ author: { accountId: 'u1' }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'app', text: '@Bot' } }, { type: 'text', text: ' hi' }] }] } }))
    expect(await jira.getComment('SAM1-7', '10001', 'app')).toEqual({ authorId: 'u1', text: 'hi' })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(`${BASE}/rest/api/3/issue/SAM1-7/comment/10001?expand=properties`)
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer app-token')
  })

  it('reads the author type, visibility and JSM internal flag of a comment', async () => {
    const visibility = { type: 'group', value: 'jira-devs', identifier: 'g1' }
    const internal = client(() => Response.json({ author: { accountId: 'u1', accountType: 'atlassian' }, body: 'x', visibility, jsdPublic: false }))
    expect(await internal.jira.getComment('SAM1-7', '1')).toEqual({ authorId: 'u1', authorType: 'atlassian', text: '', visibility, internal: true, jsm: true })
    const prop = client(() => Response.json({ author: { accountId: 'c1', accountType: 'customer' }, body: 'x', jsdPublic: true, properties: [{ key: 'sd.public.comment', value: { internal: true } }] }))
    expect(await prop.jira.getComment('SAM1-7', '1')).toMatchObject({ authorType: 'customer', internal: true, jsm: true })
    const plain = client(() => Response.json({ author: { accountId: 'u1' }, body: 'x', visibility: { type: 'other', value: 'v' } }))
    expect(await plain.jira.getComment('SAM1-7', '1')).toEqual({ authorId: 'u1', text: '' })
  })

  it('posts a comment with the visibility and the JSM internal property', async () => {
    const { jira, fetchImpl } = client(() => Response.json({ id: '9' }))
    const doc = { type: 'doc' as const, version: 1 as const, content: [] }
    await jira.addComment('SAM1-7', doc, { visibility: { type: 'role', value: 'Developers' }, internal: true })
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({
      body: doc,
      visibility: { type: 'role', value: 'Developers' },
      properties: [{ key: 'sd.public.comment', value: { internal: true } }],
    })
    await jira.addComment('SAM1-7', doc)
    expect(JSON.parse(fetchImpl.mock.calls[1][1]!.body as string)).toEqual({ body: doc })
  })

  it('maps an issue and its project', async () => {
    const { jira } = client(() => Response.json({ id: '10007', key: 'SAM1-7', fields: { summary: 'S', project: { id: '1', key: 'SAM1' }, status: { name: 'Done' }, labels: ['a', 2], assignee: { displayName: 'Ada' } } }))
    expect(await jira.getIssue('SAM1-7')).toEqual({ id: '10007', key: 'SAM1-7', projectId: '1', projectKey: 'SAM1', summary: 'S', type: undefined, status: 'Done', priority: undefined, assignee: 'Ada', labels: ['a'], due: undefined })
  })

  it('treats a missing settings property as default-deny and surfaces other errors', async () => {
    const missing = client(() => Response.json({ errorMessages: ['not found'] }, { status: 404 }))
    expect(await missing.jira.getProjectSettings('SAM1')).toEqual({ allowWriteback: false, writebackKinds: [] })
    const denied = client(() => Response.json({ errorMessages: ['nope'], errors: { a: 'b' } }, { status: 403 }))
    await expect(denied.jira.getProjectSettings('SAM1')).rejects.toEqual(new JiraApiError(403, 'nope b'))
  })

  it('checks permissions for one account on one issue', async () => {
    const { jira, fetchImpl } = client(() => Response.json({ projectPermissions: [{ permission: 'ADD_COMMENTS', issues: [10007] }, { permission: 'EDIT_ISSUES', issues: [] }] }))
    expect(await jira.permittedFor('u1', '10007', ['ADD_COMMENTS', 'EDIT_ISSUES'])).toEqual(new Set(['ADD_COMMENTS']))
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({ accountId: 'u1', projectPermissions: [{ permissions: ['ADD_COMMENTS', 'EDIT_ISSUES'], issues: [10007] }] })
  })

  it('posts comments, attachments, links, issues and transitions', async () => {
    const calls: { url: string; method?: string; headers?: Record<string, string> }[] = []
    const { jira } = client((url, init) => {
      calls.push({ url, method: init.method, headers: init.headers as Record<string, string> })
      if (url.endsWith('/transitions') && init.method === 'GET') return Response.json({ transitions: [{ id: 31, name: 'Finish', to: { name: 'Done' } }] })
      return Response.json({ id: '9', key: 'SAM1-8' })
    })
    expect(await jira.addComment('SAM1-7', { type: 'doc', version: 1, content: [] })).toBe('9')
    await jira.attach('SAM1-7', 'c.png', new Uint8Array([1, 2]))
    expect(calls[1].headers!['X-Atlassian-Token']).toBe('no-check')
    expect(await jira.createIssue({ summary: 'x' })).toBe('SAM1-8')
    await jira.linkIssues('Relates', 'SAM1-7', 'SAM1-8')
    await jira.updateFields('SAM1-7', { labels: [] })
    expect(await jira.transitions('SAM1-7')).toEqual([{ id: '31', name: 'Finish', to: 'Done' }])
    await jira.transition('SAM1-7', '31')
    expect(calls.map((c) => `${c.method} ${c.url.replace(BASE, '')}`)).toEqual([
      'POST /rest/api/3/issue/SAM1-7/comment',
      'POST /rest/api/3/issue/SAM1-7/attachments',
      'POST /rest/api/3/issue',
      'POST /rest/api/3/issueLink',
      'PUT /rest/api/3/issue/SAM1-7',
      'GET /rest/api/3/issue/SAM1-7/transitions',
      'POST /rest/api/3/issue/SAM1-7/transitions',
    ])
  })

  it('parseSettings is default-deny', () => {
    expect(parseSettings({ allowWriteback: 'yes', writebackKinds: ['a', 1], agentFqn: ' D.S.A ' })).toEqual({ agentFqn: 'D.S.A', allowWriteback: false, writebackKinds: ['a'] })
  })
})
