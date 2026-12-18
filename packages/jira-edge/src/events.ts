// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The comment bot's edge half. Jira sends every comment event; the edge forwards only the ones that ask
// for the bot (the app @mentioned, or the comment starts with JIRA_BOT_TRIGGER), so ordinary comments
// never reach Snowflake. The FIT authenticates the delivery but does not sign its body, so before the
// edge signs a Snowflake token for the commenter it re-reads the comment from Jira with the app's token
// and takes the author from there.
import type { JiraEdgeEnv } from './env'
import { parseUserMap, type FetchFn } from './identity'

export const DEFAULT_TRIGGER = '/snowflake'
const LOOKUP_TIMEOUT_MS = 2500
const APP_ID_TTL_MS = 3_600_000
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/

export interface CommentEvent {
  eventType: string
  issueKey: string
  commentId: string
  authorId?: string
  text: string
  mentioned: string[]
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** The first text in an ADF document (or a plain string body), enough to see a leading trigger. */
export function leadingText(body: unknown, max = 200): string {
  if (typeof body === 'string') return body.slice(0, max)
  let out = ''
  const walk = (n: unknown): boolean => {
    const { type, text, content } = obj(n)
    if (type === 'text' && typeof text === 'string') out += text
    if (out.length >= max) return true
    return Array.isArray(content) && content.some(walk)
  }
  walk(body)
  return out.slice(0, max)
}

export function parseCommentEvent(raw: string): CommentEvent | null {
  let body: Record<string, unknown>
  try {
    body = obj(JSON.parse(raw))
  } catch {
    return null
  }
  const issue = obj(body.issue)
  const comment = obj(body.comment)
  const eventType = str(body.eventType)
  const issueKey = str(issue.key)
  const commentId = str(comment.id) ?? (typeof comment.id === 'number' ? String(comment.id) : undefined)
  if (!eventType || !issueKey || !commentId) return null
  const mentioned = Array.isArray(body.mentionedAccountIds) ? body.mentionedAccountIds.filter((a): a is string => typeof a === 'string') : []
  return { eventType, issueKey, commentId, authorId: str(obj(comment.author).accountId), text: leadingText(comment.body), mentioned }
}

/** Whether the comment asks for the bot. `appAccountId` is the app's own Jira user. */
export function isTriggered(e: CommentEvent, trigger: string, appAccountId: string | undefined): boolean {
  if (appAccountId && e.authorId === appAccountId) return false
  if (e.eventType === 'avi:jira:mentioned:comment') return !!appAccountId && e.mentioned.includes(appAccountId)
  return e.text.trimStart().toLowerCase().startsWith(trigger.toLowerCase())
}

async function jiraGet(fetchFn: FetchFn, apiBase: string, path: string, appToken: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchFn(`${apiBase.replace(/\/$/, '')}${path}`, {
      headers: { Authorization: `Bearer ${appToken}`, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return null
    }
    return obj(await res.json())
  } catch {
    return null
  }
}

// The app's accountId per installation: stable, so cached for an hour per isolate / process. Cached
// only once /myself proves the token is the app's own (accountType 'app'), never from a user's token.
const appIds = new Map<string, { id: string; until: number }>()

/** The app's own accountId, 'not-app' when the token belongs to someone else, or undefined when Jira is unreachable. */
export async function appAccountId(
  fetchFn: FetchFn,
  installationId: string,
  apiBase: string,
  appToken: string,
  now = Date.now(),
): Promise<string | 'not-app' | undefined> {
  const hit = appIds.get(installationId)
  if (hit && hit.until > now) return hit.id
  const me = await jiraGet(fetchFn, apiBase, '/rest/api/3/myself', appToken)
  if (!me) return undefined
  const id = str(me.accountId)
  if (!id || me.accountType !== 'app') return 'not-app'
  appIds.set(installationId, { id, until: now + APP_ID_TTL_MS })
  return id
}

export function resetEventCachesForTest(): void {
  appIds.clear()
}

export interface VerifiedAuthor {
  accountId: string
  /** 'atlassian' (a Jira user), 'customer' (a JSM portal-only customer), 'app', or unknown. */
  accountType?: string
}

/** The comment's author as Jira reports it now, or null when the comment cannot be read. */
export async function verifiedAuthor(fetchFn: FetchFn, apiBase: string, e: CommentEvent, appToken: string): Promise<VerifiedAuthor | null> {
  const path = `/rest/api/3/issue/${encodeURIComponent(e.issueKey)}/comment/${encodeURIComponent(e.commentId)}`
  const author = obj((await jiraGet(fetchFn, apiBase, path, appToken))?.author)
  const accountId = str(author.accountId)
  return accountId ? { accountId, accountType: str(author.accountType) } : null
}

export type BotLogin = { ok: true; login: string } | { ok: false; reason: 'email-hidden' | 'misconfigured' }

/** JIRA_USER_MAP first, then the email Jira shows the app. Hidden: fail closed (the server replies why). */
export async function botLogin(fetchFn: FetchFn, env: JiraEdgeEnv, apiBase: string, accountId: string, appToken: string): Promise<BotLogin> {
  const map = parseUserMap(env.JIRA_USER_MAP)
  if (!map) return { ok: false, reason: 'misconfigured' }
  const mapped = map.get(accountId)
  if (mapped) return { ok: true, login: mapped }
  const user = await jiraGet(fetchFn, apiBase, `/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`, appToken)
  const email = str(user?.emailAddress)?.trim() ?? ''
  return EMAIL_RE.test(email) ? { ok: true, login: email } : { ok: false, reason: 'email-hidden' }
}
