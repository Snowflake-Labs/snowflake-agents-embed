import type { BridgeInit, BridgeObjectContext, BridgeSettings } from '../host/bridge.js'

export const MAX_FIELDS = 25
export const MAX_VALUE_CHARS = 200
export const MAX_PREAMBLE_CHARS = 2000

export interface SapSettings {
  agentFqn?: string
  allowWriteback: boolean
  writebackKinds: string[]
  updatableFields: string[]
  createObjects: string[]
}

const EMPTY_SETTINGS: SapSettings = { allowWriteback: false, writebackKinds: [], updatableFields: [], createObjects: [] }

let object: BridgeObjectContext | null = null
let user: BridgeInit['user'] = {}
let settings: SapSettings = { ...EMPTY_SETTINGS }
let where: { surface?: BridgeInit['surface']; name?: string; system?: string; app?: string } = {}
let theme: BridgeInit['theme']

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

export function applyInit(init: BridgeInit): void {
  const s: Partial<BridgeSettings> = init.settings ?? {}
  object = init.context && typeof init.context.semanticObject === 'string' && init.context.semanticObject ? init.context : null
  user = init.user ?? {}
  settings = {
    ...(s.agentFqn ? { agentFqn: s.agentFqn } : {}),
    allowWriteback: s.allowWriteback === true,
    writebackKinds: strings(s.writebackKinds),
    updatableFields: strings(s.updatableFields),
    createObjects: strings(s.createObjects),
  }
  where = { surface: init.surface, name: init.surfaceName, system: init.system, app: init.app }
  theme = init.theme === 'dark' ? 'dark' : init.theme === 'light' ? 'light' : undefined
}

export function resetContext(): void {
  object = null
  user = {}
  settings = { ...EMPTY_SETTINGS }
  where = {}
  theme = undefined
}

export const getObject = (): BridgeObjectContext | null => object
export const getSettings = (): SapSettings => settings
export const getTheme = (): BridgeInit['theme'] => theme
export const getCurrentUserName = (): string | undefined => user.name || undefined

/** One line, no code fences or control characters, capped: object values are untrusted text. */
export function sanitize(value: unknown, max = MAX_VALUE_CHARS): string {
  const s = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/`+/g, "'")
    .trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

export function buildContextPreamble(): string | undefined {
  if (!object && !where.name && !where.app) return undefined
  const lines = ['[SAP context]']
  if (where.name) lines.push(`Surface: ${sanitize(where.name, 80)}`)
  if (where.system) lines.push(`System: ${sanitize(where.system, 40)}`)
  if (where.app) lines.push(`App: ${sanitize(where.app, 80)}`)
  if (object) {
    lines.push(`Object: ${sanitize(object.semanticObject, 60)}${object.key ? ` ${sanitize(object.key, 80)}` : ''}`)
    if (object.displayValue && object.displayValue !== object.key) lines.push(`Record: ${sanitize(object.displayValue)}`)
    const entries = Object.entries(object.fields ?? {}).slice(0, MAX_FIELDS)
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
  createObjects: readonly string[] = [],
): string | undefined {
  if (!kinds.length) return undefined
  const hints: Record<string, string> = {
    openApp: '{"action":"openApp","semanticObject":"SalesOrder","launchAction":"display","params":{"SalesOrder":"4500000123"}}',
    openUrl: '{"action":"openUrl","url":"https://..."}',
    setFilter: '{"action":"setFilter","semanticObject":"SalesOrder","launchAction":"manage","filters":{"SoldToParty":"1000"}} (opens the app with the filter)',
    addNote: '{"action":"addNote","text":"..."} (a note on the current object)',
    updateField: '{"action":"updateField","field":"<one of the Updatable fields>","value":"..."} (current object only)',
    createDraft: '{"action":"createDraft","object":"<one of the Creatable objects>","fields":{"Material":"..."}} (a draft the user reviews in SAP)',
  }
  const lines = kinds.filter((k) => hints[k]).map((k) => `- ${k}: ${hints[k]}`)
  if (!lines.length) return undefined
  const out = ['[SAP actions] To act in SAP, emit one fenced block with language sap-action containing JSON:', ...lines]
  if (kinds.includes('updateField')) {
    const names = updatableFields.slice(0, MAX_FIELDS).map((f) => sanitize(f, 80))
    out.push(`Updatable fields: ${names.length ? names.join(', ') : 'none'}`)
    out.push('Only update a listed field. For any other field, say you cannot change it and do not emit a block.')
  }
  if (kinds.includes('createDraft')) {
    const names = createObjects.slice(0, MAX_FIELDS).map((t) => sanitize(t, 80))
    out.push(`Creatable objects: ${names.length ? names.join(', ') : 'none'}`)
  }
  out.push('The app applies each block (writes wait for the user to click Confirm, and run under their own SAP authorizations) and shows the result itself, so never say a change was made.')
  return out.join('\n')
}
