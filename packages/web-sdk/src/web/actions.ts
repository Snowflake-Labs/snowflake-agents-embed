// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The web-action fence. The SPA validates each action, then the embedding page's onAction runs it.
import { createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import {
  BUILTIN_ACTIONS, CUSTOM_ACTION, FILTER_OPS, MAX_CUSTOM_PAYLOAD_BYTES, utf8Bytes,
  type ActionRequest, type ActionResult, type WebAction,
} from '@snowflake-agents/web-sdk/protocol'
import { getBridge } from '../host/bridge.js'
import { getEmbedState } from '../host/state.js'

export const FENCE_LANGUAGE = 'web-action'
const MAX_URL = 2000
const MAX_FIELD = 128
const MAX_VALUES = 100
const MAX_TEXT = 1000
const CONTROL = /[\u0000-\u001f\u007f]/

export interface FenceAction {
  action: string
  [field: string]: unknown
}

type Scalar = string | number | boolean | null

function scalar(v: unknown): v is Scalar {
  if (v === null || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  return typeof v === 'string' && v.length <= MAX_TEXT
}

/** Same-site paths only: "/x", "?q" or "#f"; never "//host" or a backslash. */
export function isRelativePath(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_URL && /^[/?#]/.test(v)
    && !v.startsWith('//') && !v.includes('\\') && !CONTROL.test(v)
}

function httpsUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > MAX_URL) return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null
  } catch {
    return null
  }
}

function filter(raw: Record<string, unknown>): FenceAction | string {
  const field = raw.field
  if (typeof field !== 'string' || !field.trim() || field.length > MAX_FIELD || CONTROL.test(field)) return 'setFilter needs a field name.'
  const op = raw.op ?? 'eq'
  if (typeof op !== 'string' || !(FILTER_OPS as readonly string[]).includes(op)) return `op must be one of ${FILTER_OPS.join(', ')}.`
  const out: FenceAction = { action: 'setFilter', field: field.trim(), op }
  const v = raw.value
  if (op === 'clear') return out
  if (op === 'eq') {
    if (!scalar(v)) return 'eq needs one string, number, boolean or null value.'
  } else if (op === 'in') {
    if (!Array.isArray(v) || !v.length || v.length > MAX_VALUES || !v.every(scalar)) return `in needs a list of 1 to ${MAX_VALUES} values.`
  } else if (!Array.isArray(v) || v.length !== 2 || !v.every(scalar) || (v[0] === null && v[1] === null)) {
    return 'range needs [min, max]; use null for an open end.'
  }
  out.value = v
  return out
}

export function normalize(raw: Record<string, unknown>, kind: string): FenceAction | string {
  switch (kind) {
    case 'navigate':
      return isRelativePath(raw.path) ? { action: kind, path: raw.path } : 'navigate needs a relative path such as /orders/123.'
    case 'openUrl': {
      const url = httpsUrl(raw.url)
      return url ? { action: kind, url } : 'Only https links can be opened.'
    }
    case 'setFilter':
      return filter(raw)
    default: {
      if (!CUSTOM_ACTION.test(kind)) return `Unsupported action "${kind}".`
      const payload = raw.payload ?? null
      if (utf8Bytes(JSON.stringify(payload)) > MAX_CUSTOM_PAYLOAD_BYTES) return `payload is larger than ${MAX_CUSTOM_PAYLOAD_BYTES} bytes.`
      return { action: kind, payload }
    }
  }
}

export function toWebAction({ action, ...params }: FenceAction): WebAction {
  return { kind: action, ...params }
}

export async function execute(a: FenceAction): Promise<string> {
  const req: ActionRequest = { action: toWebAction(a) }
  const res = await getBridge().request<ActionResult | undefined>('action', req)
  if (res && res.ok === false) throw new Error(typeof res.message === 'string' && res.message ? res.message : 'The page did not apply the action.')
  return typeof res?.message === 'string' && res.message ? res.message : 'Done.'
}

/** The page's allowedActions; custom kinds exist only once a page lists them by name. */
function pageKinds(): string[] {
  return getEmbedState().allowedActions
}

function implementedKinds(): string[] {
  return [...BUILTIN_ACTIONS, ...pageKinds().filter((k) => CUSTOM_ACTION.test(k))]
}

/** Kinds that never auto-run; the chip shows Confirm. */
export const CONFIRM_KINDS: ReadonlySet<string> = new Set(['openUrl'])

export const webRegistration: WritebackRegistration<FenceAction> = {
  fenceLanguage: FENCE_LANGUAGE,
  get kinds() { return implementedKinds() },
  normalize,
  execute,
  authorKinds: pageKinds,
  // openUrl always waits for a click: a prompt-injected answer must not open an arbitrary https
  // page on its own. Every other kind auto-runs once, and only in a live answer (chat-core).
  get autoApplyKinds() { return implementedKinds().filter((k) => !CONFIRM_KINDS.has(k)) },
  promptBeforeAuto: () => false,
}

export const renderWebExtension = createWritebackExtension([webRegistration as WritebackRegistration])
