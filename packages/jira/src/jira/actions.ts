import { createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import { getForge } from '../host/forge.js'
import { textToAdf } from './adf.js'
import { getIssue, getSettings, getState } from './context.js'

export const WRITEBACK_KINDS = ['addComment', 'updateFields', 'createIssue', 'linkIssues', 'transitionIssue', 'openIssue', 'searchJql'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]
/** Navigation changes nothing in Jira, so it needs only the admin ceiling, on any surface. */
export const NAVIGATION_KINDS: readonly WritebackKind[] = ['openIssue', 'searchJql']
/** In-Jira navigation only. Writes, and any future kind that opens an arbitrary URL, need a click. */
export const AUTO_APPLY_KINDS: readonly WritebackKind[] = NAVIGATION_KINDS

export interface JiraAction {
  action: WritebackKind
  [field: string]: unknown
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,9}-[1-9]\d{0,8}$/
const ACCOUNT_ID = /^[\w:-]{1,128}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const NAME = /^[\w ()/&.-]{1,60}$/
const MAX_SUMMARY = 255
const MAX_TEXT = 10_000
const MAX_JQL = 2000
const MAX_LABELS = 20
const LABEL = /^[^\s]{1,255}$/

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim() : undefined)

function needIssue(): string | { key: string } {
  const issue = getIssue()
  return issue ? { key: issue.key } : 'Not applied: there is no current issue.'
}

function normalizeFields(raw: unknown): Record<string, unknown> | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'fields must be an object.'
  const f = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [name, v] of Object.entries(f)) {
    switch (name) {
      case 'summary': {
        const s = str(v)
        if (!s || s.length > MAX_SUMMARY) return `summary must be 1-${MAX_SUMMARY} characters.`
        out.summary = s
        break
      }
      case 'labels': {
        if (!Array.isArray(v) || v.length > MAX_LABELS || !v.every((l) => typeof l === 'string' && LABEL.test(l))) {
          return `labels must be up to ${MAX_LABELS} labels without spaces.`
        }
        out.labels = v
        break
      }
      case 'priority': {
        const p = str(v)
        if (!p || !NAME.test(p)) return 'priority must be a priority name.'
        out.priority = { name: p }
        break
      }
      case 'duedate': {
        if (v === null) out.duedate = null
        else if (typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))) out.duedate = v
        else return 'duedate must be YYYY-MM-DD or null.'
        break
      }
      case 'assignee': {
        if (v === null) out.assignee = null
        else if (typeof v === 'string' && ACCOUNT_ID.test(v)) out.assignee = { accountId: v }
        else return 'assignee must be an accountId or null.'
        break
      }
      default:
        return `Not applied: "${name}" can't be changed here. Editable fields: summary, labels, priority, duedate, assignee.`
    }
  }
  return Object.keys(out).length ? out : 'fields is empty.'
}

export function normalize(raw: Record<string, unknown>, kind: string): JiraAction | string {
  const out: JiraAction = { action: kind as WritebackKind }
  switch (kind) {
    case 'addComment': {
      const issue = needIssue()
      if (typeof issue === 'string') return issue
      const body = str(raw.body)
      if (!body || body.length > MAX_TEXT) return `body must be 1-${MAX_TEXT} characters.`
      return { ...out, issueKey: issue.key, body }
    }
    case 'updateFields': {
      const issue = needIssue()
      if (typeof issue === 'string') return issue
      const fields = normalizeFields(raw.fields)
      return typeof fields === 'string' ? fields : { ...out, issueKey: issue.key, fields }
    }
    case 'createIssue': {
      const projectKey = getState().projectKey
      if (!projectKey) return 'Not applied: there is no current project.'
      const issueType = str(raw.issueType) || 'Task'
      if (!NAME.test(issueType)) return 'issueType must be an issue type name.'
      const summary = str(raw.summary)
      if (!summary || summary.length > MAX_SUMMARY) return `summary must be 1-${MAX_SUMMARY} characters.`
      const description = str(raw.description)
      if (description && description.length > MAX_TEXT) return `description is longer than ${MAX_TEXT} characters.`
      const parentKey = str(raw.parentKey)
      if (parentKey && !ISSUE_KEY.test(parentKey)) return 'parentKey must be an issue key like ABC-123.'
      return { ...out, projectKey, issueType, summary, ...(description ? { description } : {}), ...(parentKey ? { parentKey } : {}) }
    }
    case 'linkIssues': {
      const issue = needIssue()
      if (typeof issue === 'string') return issue
      const linkType = str(raw.linkType) || 'Relates'
      if (!NAME.test(linkType)) return 'linkType must be a link type name.'
      const other = str(raw.issueKey)
      if (!other || !ISSUE_KEY.test(other)) return 'issueKey must be an issue key like ABC-123.'
      if (other === issue.key) return 'An issue cannot be linked to itself.'
      return { ...out, issueKey: issue.key, linkType, otherKey: other }
    }
    case 'transitionIssue': {
      const issue = needIssue()
      if (typeof issue === 'string') return issue
      const to = str(raw.to)
      if (!to || !NAME.test(to)) return 'to must be a status or transition name.'
      return { ...out, issueKey: issue.key, to }
    }
    case 'openIssue': {
      const key = str(raw.issueKey)
      if (!key || !ISSUE_KEY.test(key)) return 'issueKey must be an issue key like ABC-123.'
      return { ...out, issueKey: key }
    }
    case 'searchJql': {
      const jql = str(raw.jql)
      if (!jql || jql.length > MAX_JQL) return `jql must be 1-${MAX_JQL} characters.`
      return { ...out, jql }
    }
    default:
      return `Unsupported action "${kind}".`
  }
}

async function jira(path: string, method: string, body?: unknown): Promise<Response> {
  const forge = await getForge()
  const res = await forge.requestJira(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  if (!res.ok) {
    const detail = await res.json().catch(() => null) as { errorMessages?: string[]; errors?: Record<string, string> } | null
    const msg = [...(detail?.errorMessages ?? []), ...Object.values(detail?.errors ?? {})].join(' ') || `HTTP ${res.status}`
    throw new Error(`Jira refused the change: ${msg}`)
  }
  return res
}

const issuePath = (key: string) => `/rest/api/3/issue/${encodeURIComponent(key)}`

export async function execute(a: JiraAction): Promise<string> {
  const key = a.issueKey as string
  switch (a.action) {
    case 'addComment':
      if (getState().surface === 'portal') {
        await jira(`/rest/servicedeskapi/request/${encodeURIComponent(key)}/comment`, 'POST', { body: a.body, public: true })
        return `Comment added to your request ${key}.`
      }
      await jira(`${issuePath(key)}/comment`, 'POST', { body: textToAdf(a.body as string) })
      return `Comment added to ${key}.`
    case 'updateFields':
      await jira(issuePath(key), 'PUT', { fields: a.fields })
      return `Updated ${Object.keys(a.fields as object).join(', ')} on ${key}.`
    case 'createIssue': {
      const fields: Record<string, unknown> = {
        project: { key: a.projectKey },
        issuetype: { name: a.issueType },
        summary: a.summary,
        ...(a.description ? { description: textToAdf(a.description as string) } : {}),
        ...(a.parentKey ? { parent: { key: a.parentKey } } : {}),
      }
      const created = (await (await jira('/rest/api/3/issue', 'POST', { fields })).json()) as { key?: string }
      return `Created ${created.key ?? 'the issue'}.`
    }
    case 'linkIssues':
      await jira('/rest/api/3/issueLink', 'POST', { type: { name: a.linkType }, inwardIssue: { key }, outwardIssue: { key: a.otherKey } })
      return `Linked ${key} to ${a.otherKey as string} (${a.linkType as string}).`
    case 'transitionIssue': {
      const { transitions = [] } = (await (await jira(`${issuePath(key)}/transitions`, 'GET')).json()) as {
        transitions?: { id: string; name?: string; to?: { name?: string } }[]
      }
      const want = (a.to as string).toLowerCase()
      const t = transitions.find((x) => x.name?.toLowerCase() === want) ?? transitions.find((x) => x.to?.name?.toLowerCase() === want)
      if (!t) return `Not applied: ${key} cannot move to "${a.to as string}". Available: ${transitions.map((x) => x.to?.name ?? x.name).join(', ') || 'none'}.`
      await jira(`${issuePath(key)}/transitions`, 'POST', { transition: { id: t.id } })
      return `Moved ${key} to ${t.to?.name ?? t.name}.`
    }
    case 'openIssue':
      await (await getForge()).open(`/browse/${encodeURIComponent(key)}`)
      return `Opened ${key}.`
    case 'searchJql':
      await (await getForge()).navigate(`/issues/?jql=${encodeURIComponent(a.jql as string)}`)
      return 'Opened the search.'
  }
}

/** Portal customers may only comment on their own request (the current one). */
export const PORTAL_KINDS: readonly WritebackKind[] = ['addComment']

/** The author's kinds: the project admin's settings plus navigation; the portal gets PORTAL_KINDS. */
export function authorKinds(): string[] {
  if (getState().surface === 'portal') return [...PORTAL_KINDS]
  const s = getSettings()
  const mutating = s.allowWriteback ? s.writebackKinds.filter((k) => (WRITEBACK_KINDS as readonly string[]).includes(k)) : []
  return [...new Set([...mutating, ...NAVIGATION_KINDS])]
}

export const jiraRegistration: WritebackRegistration<JiraAction> = {
  fenceLanguage: 'jira-action',
  kinds: WRITEBACK_KINDS,
  normalize,
  execute,
  authorKinds,
  // Only navigation auto-runs (once); every write waits for the user's Confirm click.
  autoApplyKinds: AUTO_APPLY_KINDS,
  promptBeforeAuto: () => false,
}

export const renderJiraExtension = createWritebackExtension([jiraRegistration as WritebackRegistration])
