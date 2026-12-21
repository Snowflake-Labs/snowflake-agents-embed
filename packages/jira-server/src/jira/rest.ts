// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Jira REST as the app, with the system token Forge attached to one event delivery (via the edge). The
// token is held only for that turn and never stored. Every write the bot makes on a person's behalf is
// checked against that person's own Jira permissions first (permittedFor).
import { adfToText, type AdfDoc } from '../render/adf.js'
import type { FetchLike } from '../cortex.js'

const TIMEOUT_MS = 15_000
const ISSUE_FIELDS = 'summary,issuetype,status,priority,assignee,labels,duedate,description,project'
export const SETTINGS_PROPERTY = 'snowflake-agents-embed.settings'

export class JiraApiError extends Error {
  constructor(readonly status: number, readonly detail: string) {
    super(`Jira API error ${status}${detail ? `: ${detail}` : ''}`)
    this.name = 'JiraApiError'
  }
}

export interface IssueInfo {
  id: string
  key: string
  projectId?: string
  projectKey?: string
  /** 'software', 'service_desk' (JSM), 'business', ... */
  projectType?: string
  summary?: string
  type?: string
  status?: string
  priority?: string
  assignee?: string
  labels: string[]
  due?: string
  description?: string
}

export interface ProjectSettings {
  agentFqn?: string
  allowWriteback: boolean
  writebackKinds: string[]
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

export function parseSettings(raw: unknown): ProjectSettings {
  const v = obj(raw)
  const agentFqn = str(v.agentFqn)?.trim()
  return {
    ...(agentFqn ? { agentFqn } : {}),
    allowWriteback: v.allowWriteback === true,
    writebackKinds: Array.isArray(v.writebackKinds) ? v.writebackKinds.filter((k): k is string => typeof k === 'string') : [],
  }
}

/** Who may read a comment: a role or group restriction, and the JSM internal-note flag. */
export interface CommentRestriction {
  visibility?: { type: 'role' | 'group'; value?: string; identifier?: string }
  /** JSM: an internal note (sd.public.comment internal), hidden from the customer. */
  internal?: boolean
}

export interface CommentInfo extends CommentRestriction {
  authorId?: string
  /** 'atlassian' (a Jira user), 'customer' (JSM portal-only), 'app'. */
  authorType?: string
  text: string
  /** Jira reported JSM fields on the comment (jsdPublic), so the issue is a service request. */
  jsm?: boolean
}

export const JSM_PUBLIC_PROPERTY = 'sd.public.comment'

function visibilityOf(raw: unknown): CommentRestriction['visibility'] {
  const v = obj(raw)
  if (v.type !== 'role' && v.type !== 'group') return undefined
  const value = str(v.value)
  const identifier = str(v.identifier)
  if (!value && !identifier) return undefined
  return { type: v.type, ...(value ? { value } : {}), ...(identifier ? { identifier } : {}) }
}

/** internal: the sd.public.comment property says so, or jsdPublic is false. */
function internalOf(c: Json): boolean | undefined {
  const props = Array.isArray(c.properties) ? c.properties.map(obj) : []
  const prop = props.find((p) => p.key === JSM_PUBLIC_PROPERTY)
  if (prop && typeof obj(prop.value).internal === 'boolean') return obj(prop.value).internal as boolean
  return typeof c.jsdPublic === 'boolean' ? !c.jsdPublic : undefined
}

/** The comment POST body: the same visibility as the trigger, and internal on JSM when asked. */
export function commentPayload(body: AdfDoc, r: CommentRestriction = {}): Json {
  return {
    body,
    ...(r.visibility ? { visibility: r.visibility } : {}),
    ...(r.internal ? { properties: [{ key: JSM_PUBLIC_PROPERTY, value: { internal: true } }] } : {}),
  }
}

export interface JiraClient {
  getComment(issueKey: string, commentId: string, appAccountId?: string): Promise<CommentInfo>
  getIssue(issueKey: string): Promise<IssueInfo>
  getProjectSettings(projectKey: string): Promise<ProjectSettings>
  addComment(issueKey: string, body: AdfDoc, restriction?: CommentRestriction): Promise<string | undefined>
  attach(issueKey: string, filename: string, png: Uint8Array): Promise<void>
  /** The subset of `permissions` the account holds on the issue. */
  permittedFor(accountId: string, issueId: string, permissions: string[]): Promise<Set<string>>
  updateFields(issueKey: string, fields: Json): Promise<void>
  createIssue(fields: Json): Promise<string | undefined>
  linkIssues(linkType: string, inwardKey: string, outwardKey: string): Promise<void>
  transitions(issueKey: string): Promise<{ id: string; name?: string; to?: string }[]>
  transition(issueKey: string, id: string): Promise<void>
}

export function createJiraClient(apiBase: string, appToken: string, fetchImpl: FetchLike = (i, init) => fetch(i, init)): JiraClient {
  const base = apiBase.replace(/\/$/, '')
  async function call(path: string, init: { method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}): Promise<Response> {
    const res = await fetchImpl(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${appToken}`,
        Accept: 'application/json',
        ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.body ? { body: init.body } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      const d = obj(await res.json().catch(() => null))
      const msgs = [...(Array.isArray(d.errorMessages) ? d.errorMessages : []), ...Object.values(obj(d.errors))].filter((m) => typeof m === 'string')
      throw new JiraApiError(res.status, msgs.join(' '))
    }
    return res
  }
  const json = async (path: string, init?: Parameters<typeof call>[1]) => obj(await (await call(path, init)).json())
  const issuePath = (key: string) => `/rest/api/3/issue/${encodeURIComponent(key)}`

  return {
    async getComment(issueKey, commentId, appAccountId) {
      const c = await json(`${issuePath(issueKey)}/comment/${encodeURIComponent(commentId)}?expand=properties`)
      const author = obj(c.author)
      const visibility = visibilityOf(c.visibility)
      const internal = internalOf(c)
      return {
        authorId: str(author.accountId),
        authorType: str(author.accountType),
        text: adfToText(c.body, { skipMentionId: appAccountId }),
        ...(visibility ? { visibility } : {}),
        ...(internal !== undefined ? { internal } : {}),
        ...(typeof c.jsdPublic === 'boolean' ? { jsm: true } : {}),
      }
    },
    async getIssue(issueKey) {
      const r = await json(`${issuePath(issueKey)}?fields=${ISSUE_FIELDS}`)
      const f = obj(r.fields)
      const name = (v: unknown, k = 'name') => str(obj(v)[k])
      const description = adfToText(f.description, { max: 1500 })
      return {
        id: String(r.id ?? ''),
        key: str(r.key) ?? issueKey,
        projectId: name(f.project, 'id'),
        projectKey: name(f.project, 'key'),
        projectType: name(f.project, 'projectTypeKey'),
        summary: str(f.summary),
        type: name(f.issuetype),
        status: name(f.status),
        priority: name(f.priority),
        assignee: name(f.assignee, 'displayName'),
        labels: Array.isArray(f.labels) ? f.labels.filter((l): l is string => typeof l === 'string') : [],
        due: str(f.duedate),
        ...(description ? { description } : {}),
      }
    },
    async getProjectSettings(projectKey) {
      try {
        return parseSettings((await json(`/rest/api/3/project/${encodeURIComponent(projectKey)}/properties/${SETTINGS_PROPERTY}`)).value)
      } catch (e) {
        if (e instanceof JiraApiError && e.status === 404) return parseSettings(undefined)
        throw e
      }
    },
    async addComment(issueKey, body, restriction) {
      return str((await json(`${issuePath(issueKey)}/comment`, { method: 'POST', json: commentPayload(body, restriction) })).id)
    },
    async attach(issueKey, filename, png) {
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), filename)
      await call(`${issuePath(issueKey)}/attachments`, { method: 'POST', body: form, headers: { 'X-Atlassian-Token': 'no-check' } })
    },
    async permittedFor(accountId, issueId, permissions) {
      const r = await json('/rest/api/3/permissions/check', {
        method: 'POST',
        json: { accountId, projectPermissions: [{ permissions, issues: [Number(issueId)] }] },
      })
      const granted = new Set<string>()
      for (const p of Array.isArray(r.projectPermissions) ? r.projectPermissions : []) {
        const e = obj(p)
        if (typeof e.permission === 'string' && Array.isArray(e.issues) && e.issues.map(String).includes(String(issueId))) granted.add(e.permission)
      }
      return granted
    },
    async updateFields(issueKey, fields) {
      await call(issuePath(issueKey), { method: 'PUT', json: { fields } })
    },
    async createIssue(fields) {
      return str((await json('/rest/api/3/issue', { method: 'POST', json: { fields } })).key)
    },
    async linkIssues(linkType, inwardKey, outwardKey) {
      await call('/rest/api/3/issueLink', { method: 'POST', json: { type: { name: linkType }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } } })
    },
    async transitions(issueKey) {
      const r = await json(`${issuePath(issueKey)}/transitions`)
      return (Array.isArray(r.transitions) ? r.transitions : []).map((t) => {
        const o = obj(t)
        return { id: String(o.id), name: str(o.name), to: str(obj(o.to).name) }
      })
    },
    async transition(issueKey, id) {
      await call(`${issuePath(issueKey)}/transitions`, { method: 'POST', json: { transition: { id } } })
    },
  }
}
