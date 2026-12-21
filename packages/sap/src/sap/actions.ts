import { createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import { getBridge } from '../host/bridge.js'
import { getObject, getSettings } from './context.js'

export const WRITEBACK_KINDS = ['openApp', 'openUrl', 'setFilter', 'addNote', 'updateField', 'createDraft'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

/**
 * Launchpad navigation runs on its own; every write to the SAP system waits for the user's click. openUrl also waits:
 * a link to another site can carry business data out of the chat (prompt injection), so the user must see it.
 */
export const AUTO_APPLY_KINDS: readonly WritebackKind[] = ['openApp', 'setFilter']

export interface SapAction {
  action: WritebackKind
  [field: string]: unknown
}

/** An FLP semantic object / action, or a CDS field or business object name. */
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,59}$/
const MAX_TEXT = 4000
const MAX_VALUE = 2000
const MAX_URL = 2000
const MAX_PARAMS = 10
const MAX_PARAM_VALUE = 100
const MAX_CREATE_FIELDS = 20

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v.trim() : undefined
}

type Scalar = string | number | boolean | null

function scalar(v: unknown): Scalar | string {
  if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return 'value must be a string, number, boolean or null.'
  if (typeof v === 'string' && v.length > MAX_VALUE) return `value is longer than ${MAX_VALUE} characters.`
  if (typeof v === 'number' && !Number.isFinite(v)) return 'value must be a finite number.'
  return v
}

const isError = (v: Scalar | string, raw: unknown): v is string => typeof v === 'string' && v !== raw

/** CFG may list PurchaseOrderByCustomer or SalesOrder.PurchaseOrderByCustomer; the fence uses the CDS field. */
function fieldAllowed(field: string, allowed: readonly string[]): boolean {
  return allowed.some((a) => a === field || a.endsWith(`.${field}`))
}

/** Intent parameters: short strings keyed by a valid name, so nothing can smuggle a hash or a second intent. */
function intentParams(raw: unknown, label: string): Record<string, string> | string {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `${label} must be an object.`
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > MAX_PARAMS) return `${label} takes at most ${MAX_PARAMS} entries.`
  const out: Record<string, string> = {}
  for (const [k, v] of entries) {
    if (!NAME.test(k)) return `"${k}" is not a valid ${label} name.`
    const value = typeof v === 'number' || typeof v === 'boolean' ? String(v) : v
    if (typeof value !== 'string' || !value || value.length > MAX_PARAM_VALUE || /[\u0000-\u001f]/.test(value)) {
      return `${label} ${k} must be a short string.`
    }
    out[k] = value
  }
  return out
}

function intentTarget(raw: Record<string, unknown>): { semanticObject: string; launchAction: string } | string {
  const semanticObject = str(raw.semanticObject)
  const launchAction = str(raw.launchAction) ?? 'display'
  if (!semanticObject || !NAME.test(semanticObject)) return 'semanticObject must be a valid FLP semantic object.'
  if (!NAME.test(launchAction)) return 'launchAction must be a valid FLP action.'
  return { semanticObject, launchAction }
}

function normalize(raw: Record<string, unknown>, kind: string): SapAction | string {
  const out: SapAction = { action: kind as WritebackKind }
  switch (kind) {
    case 'openApp': {
      const target = intentTarget(raw)
      if (typeof target === 'string') return target
      const params = intentParams(raw.params, 'params')
      if (typeof params === 'string') return params
      return { ...out, ...target, params }
    }
    case 'setFilter': {
      const target = intentTarget(raw)
      if (typeof target === 'string') return target
      const filters = intentParams(raw.filters, 'filters')
      if (typeof filters === 'string') return filters
      if (!Object.keys(filters).length) return 'setFilter needs at least one filter.'
      return { ...out, ...target, filters }
    }
    case 'openUrl': {
      const url = str(raw.url)
      if (!url || url.length > MAX_URL) return 'openUrl needs a valid https URL.'
      let u: URL
      try { u = new URL(url) } catch { return 'openUrl needs a valid https URL.' }
      if (u.protocol !== 'https:' || u.username || u.password) return 'Only https links can be opened.'
      return { ...out, url: u.toString() }
    }
    case 'addNote': {
      const obj = getObject()
      if (!obj?.key) return 'Not applied: there is no current object.'
      const text = str(raw.text)
      if (!text) return 'addNote needs text.'
      if (text.length > MAX_TEXT) return `text is longer than ${MAX_TEXT} characters.`
      return { ...out, text, semanticObject: obj.semanticObject, key: obj.key }
    }
    case 'updateField': {
      const obj = getObject()
      if (!obj?.key) return 'Not applied: there is no current object to update.'
      const field = str(raw.field)
      if (!field || !NAME.test(field)) return 'field must be a valid field name.'
      const allowed = getSettings().updatableFields
      if (!fieldAllowed(field, allowed)) return `Not applied: "${field}" can't be changed here. Updatable fields: ${allowed.join(', ') || 'none'}.`
      const value = scalar(raw.value)
      if (isError(value, raw.value)) return value
      return { ...out, field, value, semanticObject: obj.semanticObject, key: obj.key }
    }
    case 'createDraft': {
      const object = str(raw.object)
      const objects = getSettings().createObjects
      if (!object || !NAME.test(object)) return 'object must be a valid business object name.'
      if (!objects.includes(object)) return `Not applied: drafts can't be created for "${object}" here. Creatable objects: ${objects.join(', ') || 'none'}.`
      const fields = raw.fields
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return 'createDraft needs a fields object.'
      const entries = Object.entries(fields as Record<string, unknown>)
      if (!entries.length) return 'createDraft needs at least one field.'
      if (entries.length > MAX_CREATE_FIELDS) return `createDraft takes at most ${MAX_CREATE_FIELDS} fields.`
      const clean: Record<string, Scalar> = {}
      for (const [k, v] of entries) {
        if (!NAME.test(k)) return `"${k}" is not a valid field name.`
        const value = scalar(v)
        if (isError(value, v)) return `${k}: ${value}`
        clean[k] = value
      }
      const obj = getObject()
      return { ...out, object, fields: clean, ...(obj?.key ? { parentObject: obj.semanticObject, parentKey: obj.key } : {}) }
    }
    default:
      return `Unsupported action "${kind}".`
  }
}

async function execute(a: SapAction): Promise<string> {
  const res = await getBridge().request<{ summary?: string }>({ type: 'action', action: a })
  return res?.summary || 'Done.'
}

const preview = (v: unknown, max = 160): string => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

const hostOf = (url: unknown): string => {
  try { return new URL(String(url)).host } catch { return 'another site' }
}

/** Every field and value the create will write, one per line, so the user confirms exactly what is sent. */
const fieldLines = (fields: unknown): string =>
  Object.entries((fields ?? {}) as Record<string, unknown>)
    .map(([k, v]) => `\n• ${preview(k, 80)} = “${preview(v, 120)}”`)
    .join('')

/** The Confirm prompt: what the write will change, on which object. */
export function describe(a: SapAction): string {
  const obj = getObject()
  const on = obj?.key ? `${obj.semanticObject} ${obj.key}` : 'this object'
  switch (a.action) {
    case 'addNote': return `Add a note to ${on}:\n“${preview(a.text)}”`
    case 'updateField': return `Set ${preview(a.field, 80)} to “${preview(a.value, 80)}” on ${on}?`
    case 'createDraft': return `Create a draft ${preview(a.object, 80)}${a.parentKey ? ` from ${on}` : ''}?${fieldLines(a.fields)}`
    case 'openUrl': return `Open a link to ${hostOf(a.url)} in a new tab?\n${preview(a.url, 300)}`
    default: return `Apply ${a.action}?`
  }
}

/** The author's kinds: what the plugin or section configuration enabled. Empty unless write-back is on. */
export function authorKinds(): string[] {
  const s = getSettings()
  return s.allowWriteback ? s.writebackKinds.filter((k) => (WRITEBACK_KINDS as readonly string[]).includes(k)) : []
}

export const sapRegistration: WritebackRegistration<SapAction> = {
  fenceLanguage: 'sap-action',
  kinds: WRITEBACK_KINDS,
  normalize,
  execute,
  authorKinds,
  autoApplyKinds: AUTO_APPLY_KINDS,
  promptBeforeAuto: () => false,
  describe,
}

export const renderSapExtension = createWritebackExtension([sapRegistration as WritebackRegistration])
