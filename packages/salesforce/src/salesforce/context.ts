import type { BridgeInit, BridgeRecordContext } from '../host/bridge.js'

export const MAX_FIELDS = 25
export const MAX_VALUE_CHARS = 200
export const MAX_PREAMBLE_CHARS = 2000

export interface SalesforceSettings {
  agentFqn?: string
  allowWriteback: boolean
  writebackKinds: string[]
}

let record: BridgeRecordContext | null = null
let user: BridgeInit['user'] = {}
let settings: SalesforceSettings = { allowWriteback: false, writebackKinds: [] }

export function applyInit(init: BridgeInit): void {
  record = init.context
  user = init.user ?? {}
  settings = {
    ...(init.settings?.agentFqn ? { agentFqn: init.settings.agentFqn } : {}),
    allowWriteback: init.settings?.allowWriteback === true,
    writebackKinds: Array.isArray(init.settings?.writebackKinds) ? init.settings.writebackKinds.map(String) : [],
  }
}

export function resetContext(): void {
  record = null
  user = {}
  settings = { allowWriteback: false, writebackKinds: [] }
}

export const getRecord = (): BridgeRecordContext | null => record
export const getSettings = (): SalesforceSettings => settings
export const getCurrentUserName = (): string | undefined => user.name || undefined

/** One line, no code fences or control characters, capped: record values are untrusted text. */
export function sanitize(value: unknown, max = MAX_VALUE_CHARS): string {
  const s = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/`+/g, "'")
    .trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

export function buildContextPreamble(): string | undefined {
  if (!record) return undefined
  const lines = ['[Salesforce context]']
  lines.push(`Object: ${sanitize(record.objectApiName, 80)}`)
  lines.push(`Record Id: ${sanitize(record.recordId, 18)}`)
  if (record.recordName) lines.push(`Record name: ${sanitize(record.recordName)}`)
  const entries = Object.entries(record.fields).slice(0, MAX_FIELDS)
  for (const [k, v] of entries) lines.push(`${sanitize(k, 80)}: ${v === null ? '(empty)' : sanitize(v)}`)
  if (user.name) lines.push(`User: ${sanitize(user.name, 80)}`)
  if (user.locale) lines.push(`Locale: ${sanitize(user.locale, 20)}`)
  const out = lines.join('\n')
  return out.length > MAX_PREAMBLE_CHARS ? `${out.slice(0, MAX_PREAMBLE_CHARS - 1)}…` : out
}

export function writebackPreamble(kinds: readonly string[], updatableFields: readonly string[] = []): string | undefined {
  if (!kinds.length) return undefined
  const hints: Record<string, string> = {
    navigateToRecord: '{"action":"navigateToRecord","recordId":"<15/18-char Id>"}',
    navigateToList: '{"action":"navigateToList","objectApiName":"Account"}',
    openUrl: '{"action":"openUrl","url":"https://..."}',
    updateField: '{"action":"updateField","field":"<one of the Updatable fields>","value":"..."} (current record only)',
    createTask: '{"action":"createTask","subject":"...","dueDate":"YYYY-MM-DD"} (linked to the current record)',
  }
  const lines = kinds.filter((k) => hints[k]).map((k) => `- ${k}: ${hints[k]}`)
  if (!lines.length) return undefined
  const out = ['[Salesforce actions] To act in Salesforce, emit one fenced block with language salesforce-action containing JSON:', ...lines]
  if (kinds.includes('updateField')) {
    const names = updatableFields.slice(0, MAX_FIELDS).map((f) => sanitize(f, 80))
    out.push(`Updatable fields: ${names.length ? names.join(', ') : 'none'}`)
    out.push('Only update a listed field. For any other field, say you cannot change it and do not emit a block.')
  }
  out.push('The app applies each block and shows the result itself, so never say a change was made.')
  return out.join('\n')
}
