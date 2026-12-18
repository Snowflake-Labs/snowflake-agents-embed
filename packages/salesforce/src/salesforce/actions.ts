import { createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import { getBridge } from '../host/bridge.js'
import { getRecord, getSettings } from './context.js'

export const WRITEBACK_KINDS = ['navigateToRecord', 'navigateToList', 'openUrl', 'updateField', 'createTask'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

/**
 * Only in-app navigation runs on the agent's reply (once). Record writes and openUrl (which
 * leaves Salesforce) wait for the user's Confirm click, so a prompt-injected fence cannot change
 * a record or send the user to an arbitrary site on its own.
 */
export const AUTO_APPLY_KINDS: readonly WritebackKind[] = ['navigateToRecord', 'navigateToList']

export interface SalesforceAction {
  action: WritebackKind
  [field: string]: unknown
}

const RECORD_ID = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}(__[a-z]{1,3})?$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_SUBJECT = 255
const MAX_TEXT = 2000
const MAX_URL = 2000

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v.trim() : undefined
}

function normalize(raw: Record<string, unknown>, kind: string): SalesforceAction | string {
  const out: SalesforceAction = { action: kind as WritebackKind }
  switch (kind) {
    case 'navigateToRecord': {
      const id = str(raw.recordId)
      if (!id || !RECORD_ID.test(id)) return 'recordId must be a 15 or 18 character Salesforce Id.'
      out.recordId = id
      return out
    }
    case 'navigateToList': {
      const obj = str(raw.objectApiName)
      if (!obj || !API_NAME.test(obj)) return 'objectApiName must be a valid object API name.'
      out.objectApiName = obj
      return out
    }
    case 'openUrl': {
      const url = str(raw.url)
      if (!url || url.length > MAX_URL) return 'openUrl needs a valid https URL.'
      let u: URL
      try { u = new URL(url) } catch { return 'openUrl needs a valid https URL.' }
      if (u.protocol !== 'https:' || u.username || u.password) return 'Only https links can be opened.'
      out.url = u.toString()
      return out
    }
    case 'updateField': {
      const rec = getRecord()
      if (!rec) return 'Not applied: there is no current record to update.'
      const field = str(raw.field)
      if (!field || !API_NAME.test(field)) return 'field must be a valid field API name.'
      if (!Object.prototype.hasOwnProperty.call(rec.fields, field)) {
        return `Not applied: "${field}" can't be changed here. Editable fields: ${Object.keys(rec.fields).join(', ') || 'none'}.`
      }
      const v = raw.value
      if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return 'value must be a string, number, boolean or null.'
      if (typeof v === 'string' && v.length > MAX_TEXT) return `value is longer than ${MAX_TEXT} characters.`
      if (typeof v === 'number' && !Number.isFinite(v)) return 'value must be a finite number.'
      out.field = field
      out.value = v
      out.recordId = rec.recordId
      out.objectApiName = rec.objectApiName
      return out
    }
    case 'createTask': {
      const rec = getRecord()
      const subject = str(raw.subject)
      if (!subject) return 'createTask needs a subject.'
      if (subject.length > MAX_SUBJECT) return `subject is longer than ${MAX_SUBJECT} characters.`
      out.subject = subject
      const due = str(raw.dueDate)
      if (due) {
        if (!ISO_DATE.test(due) || Number.isNaN(Date.parse(`${due}T00:00:00Z`))) return 'dueDate must be YYYY-MM-DD.'
        out.dueDate = due
      }
      const desc = str(raw.description)
      if (desc) {
        if (desc.length > MAX_TEXT) return `description is longer than ${MAX_TEXT} characters.`
        out.description = desc
      }
      if (rec && /^(00Q|003)/.test(rec.recordId)) out.whoId = rec.recordId
      else if (rec) out.whatId = rec.recordId
      return out
    }
    default:
      return `Unsupported action "${kind}".`
  }
}

function preview(v: unknown, max = 200): string {
  const t = v === null || v === undefined ? '(empty)' : String(v)
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The Confirm prompt: says exactly what the click will do. */
export function describe(a: SalesforceAction): string {
  switch (a.action) {
    case 'updateField': return `Set ${preview(a.field, 80)} to “${preview(a.value, 80)}” on this ${preview(a.objectApiName, 80)} record?`
    case 'createTask': return `Create a task “${preview(a.subject, 120)}”${a.dueDate ? ` due ${String(a.dueDate)}` : ''}?`
    case 'openUrl': return `Open this link?\n${preview(a.url)}`
    default: return `Apply ${a.action}?`
  }
}

async function execute(a: SalesforceAction): Promise<string> {
  const res = await getBridge().request<{ summary?: string }>({ type: 'action', action: a })
  return res?.summary || 'Done.'
}

/** The author's kinds: what the Lightning page's builder enabled. Empty unless write-back is on. */
export function authorKinds(): string[] {
  const s = getSettings()
  return s.allowWriteback ? s.writebackKinds.filter((k) => (WRITEBACK_KINDS as readonly string[]).includes(k)) : []
}

export const salesforceRegistration: WritebackRegistration<SalesforceAction> = {
  fenceLanguage: 'salesforce-action',
  kinds: WRITEBACK_KINDS,
  normalize,
  execute,
  authorKinds,
  autoApplyKinds: AUTO_APPLY_KINDS,
  promptBeforeAuto: () => false,
  describe,
}

export const renderSalesforceExtension = createWritebackExtension([salesforceRegistration as WritebackRegistration])
