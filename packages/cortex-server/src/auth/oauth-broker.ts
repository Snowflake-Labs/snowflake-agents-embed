import { createHash, randomBytes } from 'node:crypto'
import { safeEqual } from '../crypto/safe-equal.js'

export interface OAuthSession {
  accessToken: string
  refreshToken: string
  accessTokenExpiresAt: number
}

const PENDING_TTL_MS = 10 * 60 * 1000
const SESSION_TTL_MS = 12 * 60 * 60 * 1000
/** How long the sign-in window's completion code stays redeemable. */
export const COMPLETION_TTL_MS = 120 * 1000
const MAX_PENDING = 512
const MAX_STAGED = 512
const MAX_SESSIONS = 2048

interface Pending {
  handleKey: string
  verifier: string
  bind?: string
  hostUser?: string
  createdAt: number
}
interface Stored {
  session: OAuthSession
  createdAt: number
}
/** A finished sign-in that is not usable until the initiating window presents its completion code. */
interface Staged extends Stored {
  codeKey: string
}

const pending = new Map<string, Pending>()
const staged = new Map<string, Staged>()
const sessions = new Map<string, Stored>()

/** Sessions are keyed by sha256 of the client-held secret so the store never holds a usable bearer. */
export function handleKeyFor(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

export function isHandleKey(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value)
}

function sweep(now = Date.now()): void {
  for (const [t, p] of pending) if (now - p.createdAt > PENDING_TTL_MS) pending.delete(t)
  for (const [k, s] of staged) if (now - s.createdAt > COMPLETION_TTL_MS) staged.delete(k)
  for (const [k, s] of sessions) if (now - s.createdAt > SESSION_TTL_MS) sessions.delete(k)
}

function evict<V>(map: Map<string, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

/** True when no new flow can start. In-flight sign-ins are never evicted to make room for new ones. */
export function pendingFull(): boolean {
  sweep()
  return pending.size >= MAX_PENDING
}

/**
 * Returns a server-minted ticket (also used as OAuth `state`), or null if the handle already has a
 * live flow or session, or the pending table is full.
 */
export function createTicket(handleKey: string, verifier: string, hostUser?: string): string | null {
  sweep()
  if (sessions.has(handleKey) || staged.has(handleKey) || pending.size >= MAX_PENDING) return null
  for (const p of pending.values()) if (p.handleKey === handleKey) return null
  const ticket = randomBytes(24).toString('base64url')
  pending.set(ticket, { handleKey, verifier, hostUser, createdAt: Date.now() })
  return ticket
}

export function getTicket(ticket: string): Pending | undefined {
  sweep()
  return pending.get(ticket)
}

/** Binds a ticket to the browser that opened /oauth/start. One start per ticket. */
export function bindTicket(ticket: string): string | null {
  const p = getTicket(ticket)
  if (!p || p.bind) return null
  p.bind = randomBytes(24).toString('base64url')
  return p.bind
}

export function bindMatches(p: Pending, presented: string | undefined): boolean {
  return safeEqual(p.bind, presented)
}

/**
 * Holds a finished sign-in for `handleKey` without making it usable, and returns the single-use
 * completion code the callback page hands to the window that opened it. Knowing the handle's
 * secret is not enough: whoever called /oauth/init may not be the browser that signed in.
 */
export function stageSession(handleKey: string, session: OAuthSession): string {
  const code = randomBytes(32).toString('base64url')
  staged.delete(handleKey)
  staged.set(handleKey, { session, codeKey: handleKeyFor(code), createdAt: Date.now() })
  evict(staged, MAX_STAGED)
  return code
}

/**
 * Redeems the completion code: the staged sign-in becomes a usable session only when the code
 * matches (constant time). Any attempt consumes the staged entry, so a wrong code fails closed.
 */
export function confirmSession(handleKey: string, code: string): OAuthSession | undefined {
  sweep()
  const entry = staged.get(handleKey)
  if (!entry) return undefined
  staged.delete(handleKey)
  if (!safeEqual(entry.codeKey, handleKeyFor(code))) return undefined
  sessions.set(handleKey, { session: entry.session, createdAt: Date.now() })
  evict(sessions, MAX_SESSIONS)
  return entry.session
}

/** Stores a usable session directly, skipping the completion code. Test seam only; routes use stageSession. */
export function completeSession(handleKey: string, session: OAuthSession): void {
  sessions.set(handleKey, { session, createdAt: Date.now() })
  evict(sessions, MAX_SESSIONS)
}

export function dropTicket(ticket: string): void {
  pending.delete(ticket)
}

export function hasPending(handleKey: string): boolean {
  sweep()
  if (staged.has(handleKey)) return true
  for (const p of pending.values()) if (p.handleKey === handleKey) return true
  return false
}

export function getSession(handleKey: string): OAuthSession | undefined {
  sweep()
  return sessions.get(handleKey)?.session
}

export function updateSession(handleKey: string, session: OAuthSession): void {
  const entry = sessions.get(handleKey)
  if (!entry) return
  sessions.set(handleKey, { session, createdAt: entry.createdAt })
}

export function dropSession(handleKey: string): void {
  sessions.delete(handleKey)
}

export function oauthBrokerSize(): number {
  sweep()
  return pending.size + staged.size + sessions.size
}

export function resetOAuthBroker(): void {
  pending.clear()
  staged.clear()
  sessions.clear()
}
