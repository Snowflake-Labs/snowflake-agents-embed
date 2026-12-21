import { createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import { getBridge } from '../host/bridge.js'
import { getRecord, getSettings } from './context.js'

export const WRITEBACK_KINDS = [
  'openRecord', 'openList', 'openUrl', 'addWorkNote', 'addComment', 'updateField', 'createRecord',
] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

/**
 * Instance navigation runs on its own; every write to the instance waits for the user's click. openUrl also waits:
 * a link to another site can carry record or query data out of the chat (prompt injection), so the user must see it.
 */
export const AUTO_APPLY_KINDS: readonly WritebackKind[] = ['openRecord', 'openList']

export interface ServiceNowAction {
  action: WritebackKind
  [field: string]: unknown
}

const NAME = /^[a-z][a-z0-9_]{0,79}$/
const SYS_ID = /^[0-9a-f]{32}$/
const MAX_QUERY = 1000
const MAX_TEXT = 4000
const MAX_VALUE = 2000
const MAX_URL = 2000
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

function journal(raw: Record<string, unknown>, out: ServiceNowAction): ServiceNowAction | string {
  const rec = getRecord()
  if (!rec) return 'Not applied: there is no current record.'
  const text = str(raw.text)
  if (!text) return `${out.action} needs text.`
  if (text.length > MAX_TEXT) return `text is longer than ${MAX_TEXT} characters.`
  return { ...out, text, table: rec.table, sysId: rec.sysId }
}

function normalize(raw: Record<string, unknown>, kind: string): ServiceNowAction | string {
  const out: ServiceNowAction = { action: kind as WritebackKind }
  switch (kind) {
    case 'openRecord': {
      const table = str(raw.table)
      const sysId = str(raw.sysId)?.toLowerCase()
      if (!table || !NAME.test(table)) return 'table must be a valid table name.'
      if (!sysId || !SYS_ID.test(sysId)) return 'sysId must be a 32-character sys_id.'
      return { ...out, table, sysId }
    }
    case 'openList': {
      const table = str(raw.table)
      if (!table || !NAME.test(table)) return 'table must be a valid table name.'
      const query = str(raw.query) ?? ''
      if (query.length > MAX_QUERY || /[\r\n]/.test(query)) return `query must be one line of at most ${MAX_QUERY} characters.`
      return { ...out, table, ...(query ? { query } : {}) }
    }
    case 'openUrl': {
      const url = str(raw.url)
      if (!url || url.length > MAX_URL) return 'openUrl needs a valid https URL.'
      let u: URL
      try { u = new URL(url) } catch { return 'openUrl needs a valid https URL.' }
      if (u.protocol !== 'https:' || u.username || u.password) return 'Only https links can be opened.'
      return { ...out, url: u.toString() }
    }
    case 'addWorkNote':
    case 'addComment':
      return journal(raw, out)
    case 'updateField': {
      const rec = getRecord()
      if (!rec) return 'Not applied: there is no current record to update.'
      const field = str(raw.field)
      if (!field || !NAME.test(field)) return 'field must be a valid field name.'
      const allowed = getSettings().updatableFields
      if (!allowed.includes(field)) return `Not applied: "${field}" can't be changed here. Updatable fields: ${allowed.join(', ') || 'none'}.`
      const value = scalar(raw.value)
      if (isError(value, raw.value)) return value
      return { ...out, field, value, table: rec.table, sysId: rec.sysId }
    }
    case 'createRecord': {
      const table = str(raw.table)
      const tables = getSettings().createTables
      if (!table || !NAME.test(table)) return 'table must be a valid table name.'
      if (!tables.includes(table)) return `Not applied: records can't be created in "${table}" here. Creatable tables: ${tables.join(', ') || 'none'}.`
      const fields = raw.fields
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return 'createRecord needs a fields object.'
      const entries = Object.entries(fields as Record<string, unknown>)
      if (!entries.length) return 'createRecord needs at least one field.'
      if (entries.length > MAX_CREATE_FIELDS) return `createRecord takes at most ${MAX_CREATE_FIELDS} fields.`
      const clean: Record<string, Scalar> = {}
      for (const [k, v] of entries) {
        if (!NAME.test(k)) return `"${k}" is not a valid field name.`
        const value = scalar(v)
        if (isError(value, v)) return `${k}: ${value}`
        clean[k] = value
      }
      const rec = getRecord()
      return { ...out, table, fields: clean, ...(rec ? { parentTable: rec.table, parentSysId: rec.sysId } : {}) }
    }
    default:
      return `Unsupported action "${kind}".`
  }
}

async function execute(a: ServiceNowAction): Promise<string> {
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

/** The Confirm prompt: what the write will change, on which record. */
export function describe(a: ServiceNowAction): string {
  const on = getRecord()?.number ?? 'this record'
  switch (a.action) {
    case 'addWorkNote': return `Add a work note to ${on}:\n“${preview(a.text)}”`
    case 'addComment': return `Add a comment to ${on} (visible to the caller):\n“${preview(a.text)}”`
    case 'updateField': return `Set ${preview(a.field, 80)} to “${preview(a.value, 80)}” on ${on}?`
    case 'createRecord': return `Create a record in ${preview(a.table, 80)}${a.parentSysId ? ` under ${on}` : ''}?${fieldLines(a.fields)}`
    case 'openUrl': return `Open a link to ${hostOf(a.url)} in a new tab?\n${preview(a.url, 300)}`
    default: return `Apply ${a.action}?`
  }
}

/** The author's kinds: what the page's builder enabled. Empty unless write-back is on. */
export function authorKinds(): string[] {
  const s = getSettings()
  return s.allowWriteback ? s.writebackKinds.filter((k) => (WRITEBACK_KINDS as readonly string[]).includes(k)) : []
}

export const servicenowRegistration: WritebackRegistration<ServiceNowAction> = {
  fenceLanguage: 'servicenow-action',
  kinds: WRITEBACK_KINDS,
  normalize,
  execute,
  authorKinds,
  autoApplyKinds: AUTO_APPLY_KINDS,
  promptBeforeAuto: () => false,
  describe,
}

export const renderServiceNowExtension = createWritebackExtension([servicenowRegistration as WritebackRegistration])
