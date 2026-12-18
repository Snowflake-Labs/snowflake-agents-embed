// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Bridge protocol v1 between the embedding page (this SDK) and the chat iframe served by the edge.
// Both sides import this module, so the wire format lives in one place. Every message is an envelope
// {src, v, id, type?, ok?, data?, error?}; receivers check event.origin and event.source before reading it.

export const BRIDGE_SOURCE = 'snowflake-agents'
export const PROTOCOL_VERSION = 1
export const REQUEST_TIMEOUT_MS = 15_000

/** Iframe → page requests. `hello` opens the handshake; the page answers it with InitData. */
export type FrameRequestType = 'hello' | 'getToken' | 'action' | 'event'
/** Page → iframe pushes, sent only after the handshake. */
export type PagePushType = 'setContext' | 'setTheme' | 'setAgent' | 'newThread'
export type MessageType = FrameRequestType | PagePushType

export interface Envelope<T = unknown> {
  src: typeof BRIDGE_SOURCE
  v: number
  id: string
  /** Set on requests and pushes; absent on replies. */
  type?: MessageType
  /** Set on replies. */
  ok?: boolean
  data?: T
  error?: string
}

export type ThemeMode = 'light' | 'dark' | 'auto'
export const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'auto']

export interface InitData {
  agent?: string
  allowedActions: string[]
  theme: ThemeMode
  context?: PageContext
  allowMicrophone: boolean
  /** True when the page supplied getToken (embedder-jwt or oidc). */
  hasTokenProvider: boolean
}

export interface HelloData {
  nonce: string
}

export interface TokenData {
  token: string
  /** Seconds until the token expires, when the provider knows. */
  expiresIn?: number
}

export interface WebAction {
  kind: string
  [param: string]: unknown
}

export interface ActionRequest {
  action: WebAction
  /** The assistant message that carried the action; each runs once per message. */
  messageId?: string
}

export interface ActionResult {
  ok: boolean
  message?: string
}

export type EmbedEvent =
  | { type: 'threadChange'; threadId: string | null }
  | { type: 'agentChange'; agent: string }
  | { type: 'authError'; message: string; status?: number }
  | { type: 'error'; message: string }

export type ContextValue = string | number | boolean | null | ContextValue[] | { [key: string]: ContextValue }
export type PageContext = { [key: string]: ContextValue }

// --- write-back kinds -------------------------------------------------------------------------

export const BUILTIN_ACTIONS = ['navigate', 'openUrl', 'setFilter'] as const
export type BuiltinAction = (typeof BUILTIN_ACTIONS)[number]
export const CUSTOM_ACTION = /^custom:[a-z][\w-]{0,31}$/
export const FILTER_OPS = ['eq', 'in', 'range', 'clear'] as const
export const MAX_CUSTOM_PAYLOAD_BYTES = 4096

export function isActionKind(kind: unknown): kind is string {
  return typeof kind === 'string' && ((BUILTIN_ACTIONS as readonly string[]).includes(kind) || CUSTOM_ACTION.test(kind))
}

/** Valid, de-duplicated kinds in input order; anything else is dropped. */
export function normalizeAllowedActions(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  return [...new Set(list.filter(isActionKind))]
}

// --- page context -----------------------------------------------------------------------------

export const MAX_CONTEXT_DEPTH = 4
export const MAX_CONTEXT_KEYS = 50
export const MAX_CONTEXT_BYTES = 8192

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string }

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

/**
 * Copies a page context into plain JSON: at most MAX_CONTEXT_DEPTH levels and MAX_CONTEXT_KEYS keys in
 * total, control characters stripped, MAX_CONTEXT_BYTES of UTF-8 JSON. Rejects instead of truncating so
 * the embedder learns its context was too big.
 */
export function checkContext(input: unknown): Checked<PageContext> {
  if (!isPlainObject(input)) return { ok: false, error: 'context must be a plain object' }
  let keys = 0
  const copy = (v: unknown, depth: number): ContextValue => {
    if (v === null || typeof v === 'boolean') return v
    if (typeof v === 'string') return v.replace(CONTROL, '')
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error('context numbers must be finite')
      return v
    }
    if (depth >= MAX_CONTEXT_DEPTH) throw new Error(`context is nested deeper than ${MAX_CONTEXT_DEPTH} levels`)
    if (Array.isArray(v)) return v.map((x) => copy(x, depth + 1))
    if (isPlainObject(v)) {
      const out: Record<string, ContextValue> = {}
      for (const [k, x] of Object.entries(v)) {
        if (++keys > MAX_CONTEXT_KEYS) throw new Error(`context has more than ${MAX_CONTEXT_KEYS} keys`)
        out[k.replace(CONTROL, '')] = copy(x, depth + 1)
      }
      return out
    }
    throw new Error(`context values must be JSON (got ${typeof v})`)
  }
  try {
    const value = copy(input, 0) as PageContext
    if (utf8Bytes(JSON.stringify(value)) > MAX_CONTEXT_BYTES) return { ok: false, error: `context is larger than ${MAX_CONTEXT_BYTES} bytes` }
    return { ok: true, value }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

export function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length
}

// --- envelopes --------------------------------------------------------------------------------

export function isEnvelope(x: unknown): x is Envelope {
  if (!x || typeof x !== 'object') return false
  const m = x as Partial<Envelope>
  return m.src === BRIDGE_SOURCE && typeof m.id === 'string' && m.id.length > 0 && m.id.length <= 64 && typeof m.v === 'number'
}

/** A known major version. A message from a newer major is ignored by the receiver. */
export function isSupportedVersion(v: number): boolean {
  return Math.floor(v) === PROTOCOL_VERSION
}

export function request<T>(id: string, type: MessageType, data?: T): Envelope<T> {
  return { src: BRIDGE_SOURCE, v: PROTOCOL_VERSION, id, type, ...(data === undefined ? {} : { data }) }
}

export function reply<T>(id: string, ok: boolean, payload?: { data?: T; error?: string }): Envelope<T> {
  return { src: BRIDGE_SOURCE, v: PROTOCOL_VERSION, id, ok, ...payload }
}

/** The peer answered ok:false, as opposed to a timeout or a closed bridge. */
export class BridgeRejection extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BridgeRejection'
  }
}

let seq = 0
export function nextId(): string {
  return `${Date.now().toString(36)}-${(++seq).toString(36)}`
}

/** 128 random bits, hex. */
export function randomNonce(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

export const NONCE = /^[0-9a-f]{32}$/

/**
 * The edge origin from a URL the embedder configured: https, or http on localhost/127.0.0.1 for
 * development. Paths are tolerated only as a trailing slash, so the iframe always loads /embed/.
 */
export function parseEdgeOrigin(value: string): string | null {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return null
  }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null
  if (u.protocol === 'https:') return u.origin
  if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u.origin
  return null
}
