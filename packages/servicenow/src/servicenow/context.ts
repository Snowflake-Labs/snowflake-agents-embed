import type { BridgeInit, BridgeRecordContext, BridgeSettings } from '../host/bridge.js'

export const MAX_FIELDS = 25
export const MAX_VALUE_CHARS = 200
export const MAX_PREAMBLE_CHARS = 2000

export interface ServiceNowSettings {
  agentFqn?: string
  allowWriteback: boolean
  writebackKinds: string[]
  updatableFields: string[]
  createTables: string[]
}

const EMPTY_SETTINGS: ServiceNowSettings = { allowWriteback: false, writebackKinds: [], updatableFields: [], createTables: [] }

let record: BridgeRecordContext | null = null
let user: BridgeInit['user'] = {}
let settings: ServiceNowSettings = { ...EMPTY_SETTINGS }
let surface: { kind?: BridgeInit['surface']; name?: string } = {}
let theme: BridgeInit['theme']

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

export function applyInit(init: BridgeInit): void {
  const s: Partial<BridgeSettings> = init.settings ?? {}
  record = init.context && typeof init.context.table === 'string' && typeof init.context.sysId === 'string' ? init.context : null
  user = init.user ?? {}
  settings = {
    ...(s.agentFqn ? { agentFqn: s.agentFqn } : {}),
    allowWriteback: s.allowWriteback === true,
    writebackKinds: strings(s.writebackKinds),
    updatableFields: strings(s.updatableFields),
    createTables: strings(s.createTables),
  }
  surface = { kind: init.surface, name: init.surfaceName }
  theme = init.theme === 'dark' ? 'dark' : init.theme === 'light' ? 'light' : undefined
}

export function resetContext(): void {
  record = null
  user = {}
  settings = { ...EMPTY_SETTINGS }
  surface = {}
  theme = undefined
}

export const getRecord = (): BridgeRecordContext | null => record
export const getSettings = (): ServiceNowSettings => settings
export const getTheme = (): BridgeInit['theme'] => theme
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
  if (!record && !surface.name) return undefined
  const lines = ['[ServiceNow context]']
  if (surface.name) lines.push(`Surface: ${sanitize(surface.name, 80)}`)
  if (record) {
    lines.push(`Table: ${sanitize(record.table, 80)}`)
    lines.push(`Sys ID: ${sanitize(record.sysId, 32)}`)
    if (record.number) lines.push(`Number: ${sanitize(record.number, 40)}`)
    if (record.displayValue && record.displayValue !== record.number) lines.push(`Record: ${sanitize(record.displayValue)}`)
    const entries = Object.entries(record.fields ?? {}).slice(0, MAX_FIELDS)
    for (const [k, v] of entries) lines.push(`${sanitize(k, 80)}: ${v === null ? '(empty)' : sanitize(v)}`)
  }
  if (user.name) lines.push(`User: ${sanitize(user.name, 80)}`)
  if (user.locale) lines.push(`Locale: ${sanitize(user.locale, 20)}`)
  const out = lines.join('\n')
  return out.length > MAX_PREAMBLE_CHARS ? `${out.slice(0, MAX_PREAMBLE_CHARS - 1)}…` : out
}

export function writebackPreamble(
  kinds: readonly string[],
  updatableFields: readonly string[] = [],
  createTables: readonly string[] = [],
): string | undefined {
  if (!kinds.length) return undefined
  const hints: Record<string, string> = {
    openRecord: '{"action":"openRecord","table":"incident","sysId":"<32-hex sys_id>"}',
    openList: '{"action":"openList","table":"incident","query":"<encoded query, optional>"}',
    openUrl: '{"action":"openUrl","url":"https://..."}',
    addWorkNote: '{"action":"addWorkNote","text":"..."} (internal work note on the current record)',
    addComment: '{"action":"addComment","text":"..."} (customer-visible comment on the current record)',
    updateField: '{"action":"updateField","field":"<one of the Updatable fields>","value":"..."} (current record only)',
    createRecord: '{"action":"createRecord","table":"<one of the Creatable tables>","fields":{"short_description":"..."}} (linked to the current record)',
  }
  const lines = kinds.filter((k) => hints[k]).map((k) => `- ${k}: ${hints[k]}`)
  if (!lines.length) return undefined
  const out = ['[ServiceNow actions] To act in ServiceNow, emit one fenced block with language servicenow-action containing JSON:', ...lines]
  if (kinds.includes('updateField')) {
    const names = updatableFields.slice(0, MAX_FIELDS).map((f) => sanitize(f, 80))
    out.push(`Updatable fields: ${names.length ? names.join(', ') : 'none'}`)
    out.push('Only update a listed field. For any other field, say you cannot change it and do not emit a block.')
  }
  if (kinds.includes('createRecord')) {
    const names = createTables.slice(0, MAX_FIELDS).map((t) => sanitize(t, 80))
    out.push(`Creatable tables: ${names.length ? names.join(', ') : 'none'}`)
  }
  out.push('The app applies each block (writes wait for the user to click Apply) and shows the result itself, so never say a change was made.')
  return out.join('\n')
}
