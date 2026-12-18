// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
//
// `jira-action` write-back from the comment bot. The agent emits fenced JSON; the server strips it from
// the reply and runs an action only when every gate allows it: the admin ceiling (JIRA_ALLOW_WRITEBACK,
// JIRA_WRITEBACK_KINDS), JIRA_BOT_WRITEBACK_KINDS, the project's settings, the commenter's own Jira
// permission for that action (the app token could do more), and a once-only claim. Default deny throughout.
import { extractWritebackFences, parseWritebackFence, type WritebackAction } from '@snowflake-agents-embed/chat-core/writeback/fence'
import { BOT_WRITEBACK_KINDS, type BotWritebackKind, type Config } from '../config.js'
import { markdownToAdf } from '../render/adf.js'
import type { CommentRestriction, IssueInfo, JiraClient, ProjectSettings } from '../jira/rest.js'
import type { StateStore } from '../state/store.js'

export const FENCE_LANGUAGE = 'jira-action'
export const WRITEBACK_CLAIM_TTL_S = 24 * 3600

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,9}-[1-9]\d{0,8}$/
const ACCOUNT_ID = /^[\w:-]{1,128}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const NAME = /^[\w ()/&.-]{1,60}$/
const LABEL = /^[^\s]{1,255}$/
const MAX_SUMMARY = 255
const MAX_TEXT = 10_000

/** The Jira permission each kind needs from the commenter (checked with /permissions/check). */
export const PERMISSION: Record<BotWritebackKind, string> = {
  addComment: 'ADD_COMMENTS',
  updateFields: 'EDIT_ISSUES',
  createIssue: 'CREATE_ISSUES',
  linkIssues: 'LINK_ISSUES',
  transitionIssue: 'TRANSITION_ISSUES',
}

export interface BotAction extends WritebackAction {
  action: BotWritebackKind
  [field: string]: unknown
}

export interface WritebackResult {
  kind: string
  ok: boolean
  message: string
}

/** Ceiling ∩ JIRA_BOT_WRITEBACK_KINDS ∩ the project's kinds. */
export function effectiveBotKinds(config: Config, settings: ProjectSettings): BotWritebackKind[] {
  if (!config.adminCeiling.allowWriteback || !settings.allowWriteback) return []
  return config.botWritebackKinds.filter((k) => config.adminCeiling.writebackKinds.includes(k) && settings.writebackKinds.includes(k))
}

const HINTS: Record<BotWritebackKind, string> = {
  addComment: '{"action":"addComment","body":"..."} (adds a separate comment to this issue)',
  updateFields: '{"action":"updateFields","fields":{"summary":"...","labels":["..."],"priority":"High","duedate":"YYYY-MM-DD","assignee":"<accountId or null>"}} (this issue; only these fields)',
  createIssue: '{"action":"createIssue","issueType":"Task","summary":"...","description":"...","parentKey":"<optional>"} (this project)',
  linkIssues: '{"action":"linkIssues","linkType":"Relates","issueKey":"ABC-123"} (links this issue)',
  transitionIssue: '{"action":"transitionIssue","to":"<status or transition name>"} (this issue)',
}

export function writebackPreamble(kinds: readonly BotWritebackKind[]): string | undefined {
  if (!kinds.length) return undefined
  return [
    `[Jira actions] To act in Jira, emit one fenced block with language ${FENCE_LANGUAGE} containing JSON:`,
    ...kinds.map((k) => `- ${k}: ${HINTS[k]}`),
    'The app applies each block and reports the result itself, so never say a change was made.',
  ].join('\n')
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim() : undefined)

function normalizeFields(raw: unknown): Record<string, unknown> | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'fields must be an object.'
  const out: Record<string, unknown> = {}
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (name === 'summary' && typeof v === 'string' && v.trim() && v.length <= MAX_SUMMARY) out.summary = v.trim()
    else if (name === 'labels' && Array.isArray(v) && v.length <= 20 && v.every((l) => typeof l === 'string' && LABEL.test(l))) out.labels = v
    else if (name === 'priority' && typeof v === 'string' && NAME.test(v.trim())) out.priority = { name: v.trim() }
    else if (name === 'duedate' && (v === null || (typeof v === 'string' && ISO_DATE.test(v)))) out.duedate = v
    else if (name === 'assignee' && (v === null || (typeof v === 'string' && ACCOUNT_ID.test(v)))) out.assignee = v === null ? null : { accountId: v }
    else return `"${name}" can't be changed here, or its value is invalid. Editable fields: summary, labels, priority, duedate, assignee.`
  }
  return Object.keys(out).length ? out : 'fields is empty.'
}

export function normalizeBotAction(raw: Record<string, unknown>, kind: string, issue: IssueInfo): BotAction | string {
  const out = { action: kind as BotWritebackKind, issueKey: issue.key }
  switch (kind) {
    case 'addComment': {
      const body = str(raw.body)
      return body && body.length <= MAX_TEXT ? { ...out, body } : `body must be 1-${MAX_TEXT} characters.`
    }
    case 'updateFields': {
      const fields = normalizeFields(raw.fields)
      return typeof fields === 'string' ? fields : { ...out, fields }
    }
    case 'createIssue': {
      if (!issue.projectKey) return 'There is no current project.'
      const issueType = str(raw.issueType) || 'Task'
      const summary = str(raw.summary)
      const description = str(raw.description)
      const parentKey = str(raw.parentKey)
      if (!NAME.test(issueType)) return 'issueType must be an issue type name.'
      if (!summary || summary.length > MAX_SUMMARY) return `summary must be 1-${MAX_SUMMARY} characters.`
      if (description && description.length > MAX_TEXT) return `description is longer than ${MAX_TEXT} characters.`
      if (parentKey && !ISSUE_KEY.test(parentKey)) return 'parentKey must be an issue key like ABC-123.'
      return { ...out, projectKey: issue.projectKey, issueType, summary, ...(description ? { description } : {}), ...(parentKey ? { parentKey } : {}) }
    }
    case 'linkIssues': {
      const linkType = str(raw.linkType) || 'Relates'
      const other = str(raw.issueKey)
      if (!NAME.test(linkType)) return 'linkType must be a link type name.'
      if (!other || !ISSUE_KEY.test(other)) return 'issueKey must be an issue key like ABC-123.'
      if (other === issue.key) return 'An issue cannot be linked to itself.'
      return { ...out, linkType, otherKey: other }
    }
    case 'transitionIssue': {
      const to = str(raw.to)
      return to && NAME.test(to) ? { ...out, to } : 'to must be a status or transition name.'
    }
    default:
      return `Unsupported action "${kind}".`
  }
}

async function run(jira: JiraClient, a: BotAction, restriction?: CommentRestriction): Promise<string> {
  const key = a.issueKey as string
  switch (a.action) {
    case 'addComment':
      // Same audience as the trigger comment: never widen a restricted or internal conversation.
      await jira.addComment(key, markdownToAdf(a.body as string), restriction)
      return `Comment added to ${key}.`
    case 'updateFields':
      await jira.updateFields(key, a.fields as Record<string, unknown>)
      return `Updated ${Object.keys(a.fields as object).join(', ')} on ${key}.`
    case 'createIssue': {
      const created = await jira.createIssue({
        project: { key: a.projectKey },
        issuetype: { name: a.issueType },
        summary: a.summary,
        ...(a.description ? { description: markdownToAdf(a.description as string) } : {}),
        ...(a.parentKey ? { parent: { key: a.parentKey } } : {}),
      })
      return `Created ${created ?? 'the issue'}.`
    }
    case 'linkIssues':
      await jira.linkIssues(a.linkType as string, key, a.otherKey as string)
      return `Linked ${key} to ${a.otherKey as string} (${a.linkType as string}).`
    case 'transitionIssue': {
      const want = (a.to as string).toLowerCase()
      const ts = await jira.transitions(key)
      const t = ts.find((x) => x.name?.toLowerCase() === want) ?? ts.find((x) => x.to?.toLowerCase() === want)
      if (!t) return `Not applied: ${key} cannot move to "${a.to as string}". Available: ${ts.map((x) => x.to ?? x.name).join(', ') || 'none'}.`
      await jira.transition(key, t.id)
      return `Moved ${key} to ${t.to ?? t.name}.`
    }
  }
}

export interface WritebackContext {
  config: Config
  jira: JiraClient
  state: StateStore
  issue: IssueInfo
  accountId: string
  /** Unique per reply: `<installation>:<comment id>`. */
  answerKey: string
  /** The trigger comment's visibility and JSM internal flag, copied to any comment the bot adds. */
  restriction?: CommentRestriction
}

export async function applyWriteback(ctx: WritebackContext, markdown: string, kinds: readonly BotWritebackKind[]): Promise<{ text: string; results: WritebackResult[] }> {
  const { bodies, text } = extractWritebackFences(markdown, FENCE_LANGUAGE)
  if (!bodies.length) return { text: markdown, results: [] }
  const ceiling = { allowSummaryData: false, maxSummaryRows: 0, ...ctx.config.adminCeiling }
  const reg = {
    fenceLanguage: FENCE_LANGUAGE,
    kinds: BOT_WRITEBACK_KINDS,
    normalize: (raw: Record<string, unknown>, kind: string) => normalizeBotAction(raw, kind, ctx.issue),
  }
  let granted: Set<string> | undefined
  const results: WritebackResult[] = []
  for (const [i, body] of bodies.entries()) {
    const parsed = parseWritebackFence<BotAction>(body, reg, ceiling, kinds)
    const kind = parsed.ok ? parsed.action.action : (/"action"\s*:\s*"(\w{1,40})"/.exec(body)?.[1] ?? 'action')
    if (!parsed.ok) {
      results.push({ kind, ok: false, message: kinds.length ? parsed.error : 'Write-back is not turned on for this project.' })
      continue
    }
    const action = parsed.action
    granted ??= await ctx.jira.permittedFor(ctx.accountId, ctx.issue.id, [...new Set(kinds.map((k) => PERMISSION[k]).concat('ASSIGN_ISSUES'))])
    const needed = [PERMISSION[action.action], ...(action.action === 'updateFields' && 'assignee' in (action.fields as object) ? ['ASSIGN_ISSUES'] : [])]
    if (!needed.every((p) => granted!.has(p))) {
      results.push({ kind, ok: false, message: `Not applied: you don't have permission to do that in Jira (${needed.join(', ')}).` })
      continue
    }
    if (!(await ctx.state.claim(`wb:${ctx.answerKey}:${i}`, WRITEBACK_CLAIM_TTL_S))) {
      results.push({ kind, ok: false, message: 'Already applied.' })
      continue
    }
    try {
      results.push({ kind, ok: true, message: await run(ctx.jira, action, ctx.restriction) })
      console.info(`[jira] write-back ${kind} applied issue=${ctx.issue.key} account=${ctx.accountId}`)
    } catch (e) {
      console.warn(`[jira] write-back ${kind} failed: ${e instanceof Error ? e.message : String(e)}`)
      results.push({ kind, ok: false, message: e instanceof Error && 'detail' in e && e.detail ? `Jira refused it: ${String(e.detail)}` : 'Jira refused the change.' })
    }
  }
  return { text, results }
}
