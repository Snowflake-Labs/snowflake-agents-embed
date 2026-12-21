/**
 * The one way the live tiers reach Jira: basic auth (JIRA_USERNAME:JIRA_API_TOKEN) behind a hard guard. The
 * scope picks the site and the only key prefix allowed there, the same split as apps/jira/scripts/teardown.sh:
 *   software: JIRA_E2E_SITE, whose host must contain "sandbox"; SFAGT* keys only (JIRA_E2E_PROJECT_PREFIX).
 *   jsm:      JIRA_E2E_JSM_SITE (any *.atlassian.net; the sandbox has no JSM), falling back to JIRA_E2E_SITE;
 *             SFJSM* keys only (JIRA_E2E_JSM_PREFIX).
 * A request to the other scope's site, or naming a key outside its prefix in its path or JSON body, is refused,
 * and SAM1 and SMS are refused everywhere. The env may narrow a prefix (SFAGTX) but never widen it. Never logs
 * credentials.
 */
import { siteHost, type SiteScope } from '../load-env.js'

export const REFUSED_KEYS = ['SAM1', 'SMS'] as const
export type KeyScope = SiteScope

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/
const ISSUE_KEY_RE = /^([A-Z][A-Z0-9_]{1,9})-\d+$/
const PREFIX = { software: ['JIRA_E2E_PROJECT_PREFIX', 'SFAGT'], jsm: ['JIRA_E2E_JSM_PREFIX', 'SFJSM'] } as const

/** The one key prefix allowed in `scope`. */
export function prefixFor(scope: KeyScope): string {
  const [name, base] = PREFIX[scope]
  const p = (process.env[name]?.trim() || base).toUpperCase()
  if (!p.startsWith(base) || !/^[A-Z0-9]{5,8}$/.test(p)) throw new Error(`refusing: ${name} must be ${base} or start with it (at most 8 characters)`)
  return p
}

/** Throws unless the site for `scope` is a bare *.atlassian.net host, and for the software site, a sandbox. */
export function assertSafeSite(scope: KeyScope = 'software'): URL {
  const host = siteHost(scope) ?? ''
  const name = scope === 'jsm' && process.env.JIRA_E2E_JSM_SITE?.trim() ? 'JIRA_E2E_JSM_SITE' : 'JIRA_E2E_SITE'
  if (!/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/i.test(host)) throw new Error(`refusing: ${name} must be a bare <site>.atlassian.net host`)
  if (name === 'JIRA_E2E_SITE' && !/sandbox/i.test(host)) throw new Error('refusing: JIRA_E2E_SITE must be a sandbox site (its host must contain "sandbox")')
  return new URL(`https://${host}`)
}

/** Throws unless `key` (a project key or an issue key) has the prefix of `scope`. */
export function assertKey(key: string, scope: KeyScope = 'software'): void {
  const project = ISSUE_KEY_RE.exec(key)?.[1] ?? key
  if ((REFUSED_KEYS as readonly string[]).includes(project)) throw new Error(`refusing: ${project} is a protected project`)
  if (!PROJECT_KEY_RE.test(project)) throw new Error(`refusing: "${key}" is not a project or issue key`)
  const p = prefixFor(scope)
  if (!project.startsWith(p)) throw new Error(`refusing: ${project} is outside the ${scope} e2e prefix ${p}`)
}

const PATH_KEYS = [
  /\/rest\/api\/[23]\/(?:issue|project)\/([A-Za-z0-9_-]+)/g,
  /\/rest\/servicedeskapi\/request\/([A-Za-z0-9_-]+)/g,
  /\/browse\/([A-Za-z0-9_-]+)/g,
]

/** Every project or issue key a REST path names; numeric ids pass (they were returned for a guarded key). */
export function keysInPath(path: string): string[] {
  const out: string[] = []
  for (const re of PATH_KEYS) for (const m of path.matchAll(re)) if (!/^\d+$/.test(m[1])) out.push(m[1])
  return out
}

/** `key` / `projectKey` string values anywhere in a JSON body. */
export function keysInBody(body: unknown): string[] {
  const out: string[] = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'key' || k === 'projectKey') && typeof x === 'string' && (ISSUE_KEY_RE.test(x) || PROJECT_KEY_RE.test(x))) out.push(x)
      else walk(x)
    }
  }
  walk(body)
  return out
}

/** Guard one request: the site and every key in its path and body. */
export function guardRequest(url: string, body: unknown, scope: KeyScope): void {
  const site = assertSafeSite(scope)
  const u = new URL(url, site)
  if (u.origin !== site.origin) throw new Error(`refusing: ${u.origin} is not the ${scope} e2e site`)
  for (const key of [...keysInPath(u.pathname), ...keysInBody(body)]) assertKey(key, scope)
}

function basicAuth(): string {
  const user = process.env.JIRA_USERNAME?.trim()
  const token = process.env.JIRA_API_TOKEN?.trim()
  if (!user || !token) throw new Error('JIRA_USERNAME and JIRA_API_TOKEN must be set in apps/jira/.env.test')
  return `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`
}

const parseBody = (init?: RequestInit): unknown => {
  if (typeof init?.body !== 'string') return undefined
  try { return JSON.parse(init.body) } catch { return undefined }
}

/**
 * A fetch for createJiraClient (packages/jira-server/src/jira/rest.ts): guarded, and its Bearer app token
 * replaced by basic auth, so the server's client runs unchanged against the sandbox site.
 */
export function guardedFetch(scope: KeyScope = 'software'): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    guardRequest(url, parseBody(init), scope)
    const headers = new Headers(init.headers)
    headers.set('Authorization', basicAuth())
    return fetch(url, { ...init, headers })
  }
}

export interface RestReply<T = Record<string, unknown>> { status: number; json: T }

/** One guarded REST call; throws on a non-2xx unless `expect` lists the status. */
export async function rest<T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
  opts: { scope?: KeyScope; expect?: number[]; headers?: Record<string, string> } = {},
): Promise<RestReply<T>> {
  const scope = opts.scope ?? 'software'
  const url = new URL(path, assertSafeSite(scope)).href
  guardRequest(url, body, scope)
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: basicAuth(),
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...opts.headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
  })
  const text = await res.text()
  let json = {} as T
  try { json = (text ? JSON.parse(text) : {}) as T } catch { /* non-JSON body */ }
  if (!res.ok && !opts.expect?.includes(res.status)) {
    const detail = json as { errorMessages?: string[]; errors?: Record<string, string> }
    const msg = [...(detail.errorMessages ?? []), ...Object.values(detail.errors ?? {})].join(' ')
    throw new Error(`${method} ${new URL(url).pathname} -> ${res.status}${msg ? `: ${msg}` : ''}`)
  }
  return { status: res.status, json }
}

/** The scope's prefix + base36 time: unique per run and within Jira's 10-character key limit. */
export function runProjectKey(scope: KeyScope = 'software'): string {
  const p = prefixFor(scope)
  const key = `${p}${Date.now().toString(36).toUpperCase().slice(-(10 - p.length))}`
  assertKey(key, scope)
  return key
}

export async function myself(): Promise<{ accountId: string; displayName?: string; emailAddress?: string }> {
  return (await rest<{ accountId: string; displayName?: string; emailAddress?: string }>('GET', '/rest/api/3/myself')).json
}

/** A throwaway company-managed software project led by the e2e user. */
export async function createProject(key: string, name: string): Promise<{ id: string; key: string }> {
  assertKey(key)
  const lead = await myself()
  const { json } = await rest<{ id: number; key: string }>('POST', '/rest/api/3/project', {
    key,
    name,
    projectTypeKey: 'software',
    projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic',
    leadAccountId: lead.accountId,
    assigneeType: 'PROJECT_LEAD',
  })
  return { id: String(json.id), key: json.key }
}

export async function deleteProject(key: string): Promise<void> {
  assertKey(key)
  await rest('DELETE', `/rest/api/3/project/${encodeURIComponent(key)}?enableUndo=false`, undefined, { expect: [404] })
}

export async function createIssue(projectKey: string, summary: string, extra: Record<string, unknown> = {}): Promise<{ id: string; key: string }> {
  assertKey(projectKey)
  const { json } = await rest<{ id: string; key: string }>('POST', '/rest/api/3/issue', {
    fields: { project: { key: projectKey }, issuetype: { name: 'Task' }, summary, ...extra },
  })
  return json
}

/** The project settings the app reads (project property snowflake-agents-embed.settings). */
export async function setProjectSettings(projectKey: string, value: Record<string, unknown>): Promise<void> {
  assertKey(projectKey)
  await rest('PUT', `/rest/api/3/project/${encodeURIComponent(projectKey)}/properties/snowflake-agents-embed.settings`, value)
}

export interface Comment { id: string; author?: { accountId?: string; displayName?: string }; body?: unknown; created?: string }

export async function comments(issueKey: string, scope: KeyScope = 'software'): Promise<Comment[]> {
  const { json } = await rest<{ comments?: Comment[] }>('GET', `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?orderBy=created&maxResults=100`, undefined, { scope })
  return json.comments ?? []
}

/** Plain text of an ADF node (enough to find a marker string). */
export function adfText(node: unknown): string {
  if (!node || typeof node !== 'object') return typeof node === 'string' ? node : ''
  const n = node as { text?: unknown; content?: unknown[]; attrs?: { text?: unknown } }
  const own = typeof n.text === 'string' ? n.text : typeof n.attrs?.text === 'string' ? n.attrs.text : ''
  return own + (Array.isArray(n.content) ? n.content.map(adfText).join(n.content.length > 1 ? ' ' : '') : '')
}

/** Poll `fn` until it returns a value, or give up after `timeoutMs`. */
export async function pollFor<T>(fn: () => Promise<T | undefined>, timeoutMs: number, everyMs = 5000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v !== undefined) return v
    if (Date.now() > deadline) return undefined
    await new Promise((r) => setTimeout(r, everyMs))
  }
}
