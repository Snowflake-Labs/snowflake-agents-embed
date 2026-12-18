/**
 * Live REST (@live, never on PRs): the server's Jira client (packages/jira-server/src/jira/rest.ts) and its
 * Markdown-to-ADF renderer against a real sandbox site, on a throwaway SFAGT<run> project deleted afterwards.
 * Basic auth JIRA_USERNAME:JIRA_API_TOKEN through helpers/site.ts guardedFetch (the client's Bearer header is
 * replaced; the guard refuses any key outside the e2e prefixes).
 * Run: npx playwright test --config apps/jira/e2e/playwright.config.ts --project=live-rest
 */
import { expect, test } from '@playwright/test'
import { createJiraClient, type JiraClient } from '../../../../packages/jira-server/src/jira/rest.js'
import { markdownToAdf } from '../../../../packages/jira-server/src/render/adf.js'
import {
  adfText, assertSafeSite, createIssue, createProject, deleteProject, guardedFetch, myself, rest, runProjectKey, setProjectSettings,
} from '../helpers/site.js'
import { skipOrFail } from '../helpers/gate.js'
import { liveRestSkipReason } from '../load-env.js'

// A 1x1 transparent PNG.
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'))

const MARKDOWN = [
  '**Weekly delivery summary**',
  '',
  '| Region | Orders | Late |',
  '| --- | ---: | ---: |',
  '| West | 120 | 4 |',
  '| East | 98 | 7 |',
  '',
  '- carrier delays in the East',
  '- one warehouse outage',
  '',
  '1. reroute via Newark',
  '2. notify customers',
  '',
  '```sql',
  'SELECT region, COUNT(*) FROM orders GROUP BY region;',
  '```',
].join('\n')

type Node = { type?: string; content?: Node[] }
const types = (n: unknown, out = new Set<string>()): Set<string> => {
  const node = n as Node
  if (node?.type) out.add(node.type)
  for (const c of node?.content ?? []) types(c, out)
  return out
}

test.describe.configure({ mode: 'serial' })

let project = ''
let a: { id: string; key: string }
let b: { id: string; key: string }
let client: JiraClient
let me: Awaited<ReturnType<typeof myself>>

test.beforeAll(async () => {
  skipOrFail(liveRestSkipReason())
  const site = assertSafeSite()
  me = await myself()
  project = runProjectKey()
  await createProject(project, `Snowflake Agents e2e REST ${project}`)
  a = await createIssue(project, 'e2e: delivery delays', { labels: ['e2e'] })
  b = await createIssue(project, 'e2e: warehouse outage')
  client = createJiraClient(site.origin, 'unused-basic-auth-replaces-it', guardedFetch())
})

test.afterAll(async () => {
  if (project) await deleteProject(project)
})

test('@live R1 getIssue reads the fields the bot puts in its preamble', async () => {
  const issue = await client.getIssue(a.key)
  expect(issue).toMatchObject({ id: a.id, key: a.key, projectKey: project, summary: 'e2e: delivery delays', type: 'Task', labels: ['e2e'] })
  expect(issue.status).toBeTruthy()
})

test('@live R2 a Markdown answer with a table, lists and code posts as ADF that Jira keeps', async () => {
  const id = await client.addComment(a.key, markdownToAdf(MARKDOWN))
  expect(id).toBeTruthy()
  const { json } = await rest<{ body: unknown }>('GET', `/rest/api/3/issue/${a.key}/comment/${id}`)
  const kinds = types(json.body)
  for (const t of ['table', 'tableRow', 'tableHeader', 'tableCell', 'bulletList', 'orderedList', 'listItem', 'codeBlock']) expect(kinds, t).toContain(t)
  expect(JSON.stringify(json.body)).toContain('"type":"strong"')
  const text = adfText(json.body)
  expect(text).toContain('West')
  expect(text).toContain('reroute via Newark')
  expect(text).toContain('SELECT region')
  expect((await client.getComment(a.key, id!)).authorId).toBe(me.accountId)
})

test('@live R3 attach uploads a chart PNG', async () => {
  await client.attach(a.key, 'e2e-chart.png', PNG)
  const { json } = await rest<{ fields: { attachment?: Array<{ filename: string; mimeType: string }> } }>('GET', `/rest/api/3/issue/${a.key}?fields=attachment`)
  expect(json.fields.attachment?.map((x) => x.filename)).toContain('e2e-chart.png')
})

test('@live R4 updateFields changes summary, labels and due date', async () => {
  await client.updateFields(a.key, { summary: 'e2e: delivery delays (updated)', labels: ['e2e', 'bot'], duedate: '2030-01-31' })
  const issue = await client.getIssue(a.key)
  expect(issue.summary).toBe('e2e: delivery delays (updated)')
  expect(issue.labels.sort()).toEqual(['bot', 'e2e'])
  expect(issue.due).toBe('2030-01-31')
})

test('@live R5 transitions lists the workflow and transition moves the issue', async () => {
  const before = (await client.getIssue(b.key)).status
  const ts = await client.transitions(b.key)
  expect(ts.length).toBeGreaterThan(0)
  const target = ts.find((t) => t.to && t.to !== before) ?? ts[0]
  await client.transition(b.key, target.id)
  expect((await client.getIssue(b.key)).status).toBe(target.to)
})

test('@live R6 linkIssues links the two issues', async () => {
  await client.linkIssues('Relates', a.key, b.key)
  const { json } = await rest<{ fields: { issuelinks?: Array<{ inwardIssue?: { key: string }; outwardIssue?: { key: string } }> } }>('GET', `/rest/api/3/issue/${a.key}?fields=issuelinks`)
  const linked = (json.fields.issuelinks ?? []).flatMap((l) => [l.inwardIssue?.key, l.outwardIssue?.key])
  expect(linked).toContain(b.key)
})

test('@live R7 permittedFor reports what the commenter may do on the issue', async () => {
  const granted = await client.permittedFor(me.accountId, a.id, ['ADD_COMMENTS', 'EDIT_ISSUES', 'TRANSITION_ISSUES'])
  expect([...granted].sort()).toEqual(['ADD_COMMENTS', 'EDIT_ISSUES', 'TRANSITION_ISSUES'])
})

test('@live R8 getProjectSettings: default-deny with nothing saved, then the saved property', async () => {
  expect(await client.getProjectSettings(project)).toEqual({ allowWriteback: false, writebackKinds: [] })
  await setProjectSettings(project, { allowWriteback: true, writebackKinds: ['addComment'] })
  expect(await client.getProjectSettings(project)).toEqual({ allowWriteback: true, writebackKinds: ['addComment'] })
})

test('@live R9 createIssue creates in the run project; the guard stops the client before it touches another', async () => {
  const key = await client.createIssue({ project: { key: project }, issuetype: { name: 'Task' }, summary: 'e2e: created by the bot client' })
  expect(key).toMatch(new RegExp(`^${project}-\\d+$`))
  await expect(client.createIssue({ project: { key: 'SAM1' }, issuetype: { name: 'Task' }, summary: 'must never be created' })).rejects.toThrow(/refusing/)
  await expect(client.getIssue('SMS-1')).rejects.toThrow(/refusing/)
})
