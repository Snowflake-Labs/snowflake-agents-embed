// The edge ends Sign in with Slack by redirecting to `/#code=<code>`: a 60 second, single-use code
// the SPA trades at POST /session/redeem for its session, so the URL never holds a usable session.
// The session is an opaque edge-sealed JWE: it carries no Snowflake credential, only the Slack
// team and user.

const SESSION_KEY = 'agents-embed-slack-edge-session'
const RETURN_KEY = 'agents-embed-slack-return'

export const SIGN_IN_PATH = '/link/start?app=1'

/** Read and strip the sign-in code the edge put in the fragment, so it never lingers in history. */
export function takeCodeFromHash(loc: Location = window.location, hist: History = window.history): string | null {
  if (!loc.hash.startsWith('#')) return null
  const code = new URLSearchParams(loc.hash.slice(1)).get('code')
  if (!code) return null
  hist.replaceState(null, '', loc.pathname + loc.search)
  return code
}

export function storedSession(): string | null {
  return sessionStorage.getItem(SESSION_KEY)
}

export function storeSession(session: string | null): void {
  if (session) sessionStorage.setItem(SESSION_KEY, session)
  else sessionStorage.removeItem(SESSION_KEY)
}

export interface DeepLink {
  agentFqn?: string
  threadId?: number
}

/** `?thread=<id>&agent=<fqn>` from the bot's "Open full analysis" button. */
export function parseDeepLink(search: string): DeepLink {
  const params = new URLSearchParams(search)
  const out: DeepLink = {}
  const agent = params.get('agent')
  if (agent && agent.length <= 765) out.agentFqn = agent
  const thread = Number(params.get('thread'))
  if (Number.isSafeInteger(thread) && thread > 0) out.threadId = thread
  return out
}

/**
 * The deep link for this load. Sign-in is a full-page round trip through Slack and Snowflake, so
 * the query string is parked in sessionStorage before leaving and restored on return.
 */
export function currentDeepLink(loc: Location = window.location): DeepLink {
  if (loc.search) return parseDeepLink(loc.search)
  const parked = sessionStorage.getItem(RETURN_KEY)
  sessionStorage.removeItem(RETURN_KEY)
  return parked ? parseDeepLink(parked) : {}
}

/** Full-page navigation to the edge's Sign in with Slack flow. */
export function startSignIn(loc: Location = window.location): void {
  if (loc.search) sessionStorage.setItem(RETURN_KEY, loc.search)
  loc.assign(SIGN_IN_PATH)
}

export class SessionGoneError extends Error {}

export interface RefreshedSession {
  session: string
  expiresIn?: number
  userName?: string
}

async function postSession(path: string, body: string, headers: Record<string, string> = {}): Promise<RefreshedSession> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })
  if (res.status === 401 || res.status === 403) throw new SessionGoneError(`${path} refused (${res.status})`)
  if (!res.ok) throw new Error(`${path} failed (${res.status})`)
  const out = (await res.json()) as { session?: unknown; expiresIn?: unknown; userName?: unknown }
  if (typeof out.session !== 'string' || !out.session) throw new Error(`${path} returned no session`)
  return {
    session: out.session,
    ...(typeof out.expiresIn === 'number' ? { expiresIn: out.expiresIn } : {}),
    ...(typeof out.userName === 'string' ? { userName: out.userName } : {}),
  }
}

/** Trade a still-valid edge session for a fresh one. A 401 means only a new sign-in can help. */
export function refreshSession(current: string): Promise<RefreshedSession> {
  return postSession('/session/refresh', '{}', { 'X-Edge-Session': current })
}

/** Spend the sign-in code for a session. A 401 means it expired or was already used. */
export function redeemCode(code: string): Promise<RefreshedSession> {
  return postSession('/session/redeem', JSON.stringify({ code }))
}
