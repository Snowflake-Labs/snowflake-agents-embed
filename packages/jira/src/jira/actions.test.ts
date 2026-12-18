import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetCachedCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { authorKinds, execute, jiraRegistration, normalize, WRITEBACK_KINDS, type JiraAction } from './actions.js'
import { allowedWritebackKinds } from './effective.js'
import { applyHostConfig, getState, loadContext, resetContext } from './context.js'
import { setForge } from '../host/forge.js'
import { fakeForge, ok, type JiraRoute } from '../test/fakeForge.js'

const ISSUE = '/rest/api/3/issue/SAM1-7'
const FIELDS = '?fields=summary,issuetype,status,priority,assignee,reporter,labels,duedate,description'
const SETTINGS = '/rest/api/3/project/SAM1/properties/snowflake-agents-embed.settings'

async function onIssue(settings: unknown = { allowWriteback: true, writebackKinds: [...WRITEBACK_KINDS] }, routes: Record<string, JiraRoute> = {}) {
  const forge = fakeForge({
    routes: { 'GET /rest/api/3/myself': ok({}), [`GET ${ISSUE}${FIELDS}`]: ok({ fields: { summary: 's' } }), [`GET ${SETTINGS}`]: ok({ value: settings }), ...routes },
  })
  setForge(forge)
  await loadContext(forge, { extension: { type: 'jira:issuePanel', issue: { key: 'SAM1-7' }, project: { key: 'SAM1' } } })
  return forge
}

const norm = (raw: Record<string, unknown>, kind: string) => normalize(raw, kind) as JiraAction | string

beforeEach(() => {
  resetContext()
  resetCachedCeiling()
  setForge(null)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ allowIssueContext: true })))
})
afterEach(() => vi.unstubAllGlobals())

describe('normalize', () => {
  it('needs a current issue for issue actions', () => {
    for (const kind of ['addComment', 'updateFields', 'linkIssues', 'transitionIssue']) {
      expect(norm({ body: 'x', fields: { summary: 'x' }, issueKey: 'A-1', to: 'Done' }, kind)).toBe('Not applied: there is no current issue.')
    }
    expect(norm({ summary: 'x' }, 'createIssue')).toBe('Not applied: there is no current project.')
  })

  it('pins issue actions to the current issue, whatever the agent says', async () => {
    await onIssue()
    expect(norm({ body: ' hi ', issueKey: 'OTHER-1' }, 'addComment')).toEqual({ action: 'addComment', issueKey: 'SAM1-7', body: 'hi' })
    expect(norm({ to: 'Done' }, 'transitionIssue')).toEqual({ action: 'transitionIssue', issueKey: 'SAM1-7', to: 'Done' })
  })

  it('allows only listed fields with valid values', async () => {
    await onIssue()
    expect(norm({ fields: { labels: ['a'], priority: 'High', duedate: null, assignee: '712020:abc', summary: 'New' } }, 'updateFields')).toEqual({
      action: 'updateFields',
      issueKey: 'SAM1-7',
      fields: { labels: ['a'], priority: { name: 'High' }, duedate: null, assignee: { accountId: '712020:abc' }, summary: 'New' },
    })
    expect(norm({ fields: { customfield_1: 'x' } }, 'updateFields')).toContain("can't be changed here")
    for (const fields of [{ labels: ['has space'] }, { duedate: '31/12/2026' }, { assignee: 'bad id!' }, { priority: '<script>' }, {}, [], 'x']) {
      expect(typeof norm({ fields }, 'updateFields')).toBe('string')
    }
  })

  it('validates keys, names and lengths', async () => {
    await onIssue()
    expect(norm({ issueKey: 'SAM1-9' }, 'openIssue')).toEqual({ action: 'openIssue', issueKey: 'SAM1-9' })
    for (const issueKey of ['sam1-9', 'SAM1-0', '../x', 'SAM1-9; DROP']) expect(typeof norm({ issueKey }, 'openIssue')).toBe('string')
    expect(norm({ issueKey: 'SAM1-7' }, 'linkIssues')).toBe('An issue cannot be linked to itself.')
    expect(norm({ issueKey: 'SAM1-8' }, 'linkIssues')).toMatchObject({ linkType: 'Relates', otherKey: 'SAM1-8' })
    expect(norm({ summary: 'S', parentKey: 'bad' }, 'createIssue')).toContain('parentKey')
    expect(norm({ summary: 'S', parentKey: 'SAM1-7', description: 'd' }, 'createIssue')).toMatchObject({ projectKey: 'SAM1', issueType: 'Task', parentKey: 'SAM1-7' })
    expect(typeof norm({ jql: 'x'.repeat(2001) }, 'searchJql')).toBe('string')
    expect(norm({}, 'deleteIssue')).toBe('Unsupported action "deleteIssue".')
  })
})

describe('execute', () => {
  it('adds a comment as ADF and updates fields', async () => {
    const forge = await onIssue(undefined, {
      [`POST ${ISSUE}/comment`]: ({ body }) => {
        expect(body).toMatchObject({ body: { type: 'doc', content: [{ type: 'paragraph' }] } })
        return Response.json({}, { status: 201 })
      },
      [`PUT ${ISSUE}`]: () => new Response(null, { status: 204 }),
    })
    expect(await execute(norm({ body: 'hi' }, 'addComment') as JiraAction)).toBe('Comment added to SAM1-7.')
    expect(await execute(norm({ fields: { labels: ['a'] } }, 'updateFields') as JiraAction)).toBe('Updated labels on SAM1-7.')
    expect(forge.requestJira).toHaveBeenCalledWith(ISSUE, { method: 'PUT', body: JSON.stringify({ fields: { labels: ['a'] } }) })
  })

  it('creates and links issues', async () => {
    await onIssue(undefined, {
      'POST /rest/api/3/issue': ({ body }) => {
        expect(body).toEqual({ fields: { project: { key: 'SAM1' }, issuetype: { name: 'Bug' }, summary: 'S' } })
        return Response.json({ key: 'SAM1-8' }, { status: 201 })
      },
      'POST /rest/api/3/issueLink': ({ body }) => {
        expect(body).toEqual({ type: { name: 'Blocks' }, inwardIssue: { key: 'SAM1-7' }, outwardIssue: { key: 'SAM1-8' } })
        return new Response(null, { status: 201 })
      },
    })
    expect(await execute(norm({ issueType: 'Bug', summary: 'S' }, 'createIssue') as JiraAction)).toBe('Created SAM1-8.')
    expect(await execute(norm({ linkType: 'Blocks', issueKey: 'SAM1-8' }, 'linkIssues') as JiraAction)).toBe('Linked SAM1-7 to SAM1-8 (Blocks).')
  })

  it('transitions by transition or status name, and lists the options when neither matches', async () => {
    const posted: unknown[] = []
    await onIssue(undefined, {
      [`GET ${ISSUE}/transitions`]: ok({ transitions: [{ id: '11', name: 'Start', to: { name: 'In Progress' } }, { id: '31', name: 'Finish', to: { name: 'Done' } }] }),
      [`POST ${ISSUE}/transitions`]: ({ body }) => {
        posted.push(body)
        return new Response(null, { status: 204 })
      },
    })
    expect(await execute(norm({ to: 'done' }, 'transitionIssue') as JiraAction)).toBe('Moved SAM1-7 to Done.')
    expect(await execute(norm({ to: 'Start' }, 'transitionIssue') as JiraAction)).toBe('Moved SAM1-7 to In Progress.')
    expect(posted).toEqual([{ transition: { id: '31' } }, { transition: { id: '11' } }])
    expect(await execute(norm({ to: 'Closed' }, 'transitionIssue') as JiraAction)).toBe('Not applied: SAM1-7 cannot move to "Closed". Available: In Progress, Done.')
  })

  it('navigates without touching Jira data', async () => {
    const forge = await onIssue()
    expect(await execute(norm({ issueKey: 'SAM1-9' }, 'openIssue') as JiraAction)).toBe('Opened SAM1-9.')
    expect(await execute(norm({ jql: 'a = b' }, 'searchJql') as JiraAction)).toBe('Opened the search.')
    expect(forge.open).toHaveBeenCalledWith('/browse/SAM1-9')
    expect(forge.navigate).toHaveBeenCalledWith('/issues/?jql=a%20%3D%20b')
  })

  it("surfaces Jira's error messages", async () => {
    await onIssue(undefined, { [`PUT ${ISSUE}`]: () => Response.json({ errors: { priority: 'Priority name is invalid' } }, { status: 400 }) })
    await expect(execute(norm({ fields: { priority: 'Nope' } }, 'updateFields') as JiraAction)).rejects.toThrow('Jira refused the change: Priority name is invalid')
  })
})

describe('authorKinds and the effective ceiling', () => {
  it('is navigation only without project settings, and only what the ceiling allows', async () => {
    await onIssue({})
    expect(authorKinds()).toEqual(['openIssue', 'searchJql'])
    expect(allowedWritebackKinds()).toEqual([])
    setCachedCeiling({ allowWriteback: true, writebackKinds: ['addComment', 'openIssue'] })
    expect(allowedWritebackKinds()).toEqual(['openIssue'])
  })

  it('intersects the ceiling with the project admin kinds', async () => {
    await onIssue({ allowWriteback: true, writebackKinds: ['addComment', 'transitionIssue', 'bogus'] })
    setCachedCeiling({ allowWriteback: true, writebackKinds: ['addComment', 'updateFields'] })
    expect(allowedWritebackKinds()).toEqual(['addComment'])
  })

  it('gives the portal only commenting on its own request, through the JSM API', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ portalAgentFqn: 'DB.S.PORTAL' })))
    const forge = fakeForge({
      routes: {
        'GET /rest/api/3/myself': ok({}),
        'GET /rest/servicedeskapi/request/SMS-2': ok({ requestFieldValues: [{ fieldId: 'summary', value: 'Broken report' }], currentStatus: { status: 'Waiting for support' } }),
        'POST /rest/servicedeskapi/request/SMS-2/comment': ({ body }) => {
          expect(body).toEqual({ body: 'Thanks', public: true })
          return Response.json({}, { status: 201 })
        },
      },
    })
    setForge(forge)
    const s = await loadContext(forge, { extension: { type: 'jiraServiceManagement:portalRequestDetail', request: { key: 'SMS-2' } } })
    expect(s.issue).toMatchObject({ key: 'SMS-2', summary: 'Broken report', status: 'Waiting for support' })
    applyHostConfig({ allowIssueContext: true, portalAgentFqn: 'DB.S.PORTAL' })
    expect(getState().settings.agentFqn).toBe('DB.S.PORTAL')
    expect(authorKinds()).toEqual(['addComment'])
    expect(await execute(norm({ body: 'Thanks' }, 'addComment') as JiraAction)).toBe('Comment added to your request SMS-2.')
  })
})

describe('auto-apply', () => {
  it('auto-runs only navigation; every write waits for a click', () => {
    const auto = jiraRegistration.autoApplyKinds ?? []
    expect(WRITEBACK_KINDS.filter((k) => auto.includes(k))).toEqual(['openIssue', 'searchJql'])
    for (const k of ['addComment', 'updateFields', 'createIssue', 'linkIssues', 'transitionIssue']) expect(auto).not.toContain(k)
    expect(jiraRegistration.promptBeforeAuto?.()).toBe(false)
  })
})
