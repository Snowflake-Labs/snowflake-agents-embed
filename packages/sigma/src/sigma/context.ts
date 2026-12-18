import { getCachedCeiling, type AdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { WRITEBACK_KINDS, type WritebackKind } from './adminCeiling.js'
import { formatCell, rowCount, selectedColumns, tableRows } from './elementData.js'
import { DEFAULT_MAX_ROWS } from './panel.js'
import { CONTROL_SLOTS, controlLabelKey, debug, getState, variableValue, type ControlSlot, type SigmaState } from './state.js'

const HARD_MAX_ROWS = 100
const MAX_BYTES = 16 * 1024
const MAX_FIELDS = 40

export interface EffectiveSettings {
  includeData: boolean
  maxRows: number
  writeback: boolean
  notes: string
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export function trimToByteBudget(text: string, maxBytes: number): string {
  const enc = new TextEncoder()
  if (enc.encode(text).length <= maxBytes) return text
  let cut = text
  while (enc.encode(cut).length > maxBytes && cut.length > 0) cut = cut.slice(0, Math.max(0, cut.length - 32))
  return `${cut.trimEnd()}\n# truncated to ${maxBytes} bytes`
}

/** The author's choices, capped by the admin ceiling (default-deny for data above it and for write-back). */
export function effectiveSettings(state: SigmaState, ceiling: AdminCeiling = getCachedCeiling()): EffectiveSettings {
  const c = state.config
  const asked = Number(c.maxRows)
  const authorRows = Number.isFinite(asked) && asked > 0 ? Math.trunc(asked) : DEFAULT_MAX_ROWS
  return {
    includeData: c.includeData !== false && ceiling.allowSummaryData,
    maxRows: Math.max(1, Math.min(authorRows, HARD_MAX_ROWS, ceiling.maxSummaryRows)),
    writeback: c.writeback === true && ceiling.allowWriteback,
    notes: typeof c.notes === 'string' ? c.notes.trim() : '',
  }
}

export interface BoundControl {
  slot: ControlSlot
  name: string
  type: string
  value: unknown
  /** False when the control comes from the author's name option because Sigma has not delivered its variable. */
  delivered: boolean
}

const LABEL_TYPE = /^(text|number|date|boolean)(-list|-range)?$/

/** Parses "Region" or "Order-Date | date-range" from the editor panel's control name option. */
export function parseControlLabel(raw: unknown): { name: string; type: string } | undefined {
  if (typeof raw !== 'string') return undefined
  const [namePart, typePart] = raw.split('|').map((x) => x.trim())
  if (!namePart) return undefined
  return { name: namePart, type: typePart && LABEL_TYPE.test(typePart) ? typePart : 'text' }
}

export function boundControls(state: SigmaState): BoundControl[] {
  const out: BoundControl[] = []
  for (const slot of CONTROL_SLOTS) {
    const v = state.variables[slot]
    if (v?.name) {
      out.push({ slot, name: v.name, type: v.defaultValue?.type ?? 'text', value: variableValue(v), delivered: true })
      continue
    }
    const label = state.config[slot] ? parseControlLabel(state.config[controlLabelKey(slot)]) : undefined
    if (label) out.push({ slot, ...label, value: undefined, delivered: false })
  }
  return out
}

/**
 * Sigma may deliver a date as epoch milliseconds, and echoes a date-range bound as
 * `{ type: 'fixed', date: <epoch ms> }`; the agent reads both as YYYY-MM-DD.
 */
function formatControlValue(value: unknown, type: string): string {
  if (type.startsWith('date')) {
    const fixed = value as { type?: unknown; date?: unknown } | null
    const ms = fixed && typeof fixed === 'object' && fixed.type === 'fixed' ? fixed.date : value
    if (typeof ms === 'number' && Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10)
  }
  return formatCell(value)
}

function describeValue(value: unknown, type: string): string {
  if (Array.isArray(value)) return value.length ? value.map((v) => formatControlValue(v, type)).join(', ') : '(none)'
  if (value && typeof value === 'object') {
    const r = value as { min?: unknown; max?: unknown }
    if ('min' in r || 'max' in r) {
      if (r.min == null && r.max == null) return '(empty)'
      return `${formatControlValue(r.min, type) || '…'} to ${formatControlValue(r.max, type) || '…'}`
    }
    return JSON.stringify(value)
  }
  const s = formatControlValue(value, type)
  return s === '' ? '(empty)' : s
}

function describeSchema(state: SigmaState): string {
  const cols = selectedColumns(state)
  if (!cols.length) return ''
  const fields = cols.map((c) => `${c.name} (${c.columnType})`)
  const shown = fields.length > MAX_FIELDS ? [...fields.slice(0, MAX_FIELDS), '…'] : fields
  return `Columns: ${shown.join('; ')}.`
}

function describeControls(controls: readonly BoundControl[]): string {
  if (!controls.length) return ''
  return `Controls: ${controls.map((c) => (c.delivered ? `${c.name} (${c.type}) = ${describeValue(c.value, c.type)}` : `${c.name} (${c.type}, current value unknown)`)).join('; ')}.`
}

export function summaryCsv(state: SigmaState, maxRows: number, maxBytes = MAX_BYTES): string {
  const cols = selectedColumns(state).slice(0, MAX_FIELDS)
  const total = rowCount(state)
  if (!cols.length || total === 0) return ''
  const header = cols.map((c) => csvEscape(c.name)).join(',')
  const body = tableRows(state, cols, maxRows).map((r) => r.map(csvEscape).join(',')).join('\n')
  const shown = Math.min(total, maxRows)
  const csv = trimToByteBudget(`${header}\n${body}`, maxBytes)
  return `Data rows (${shown}${total > maxRows ? '+' : ''}, capped to ${maxRows} rows):\n${csv}`
}

const ACTION_SCHEMAS: Record<WritebackKind, string> = {
  setControl:
    'setControl — {"action":"setControl","control":"Region","value":"West"}; list controls take "values":["West","East"], ' +
    'ranges take "min" and/or "max" (dates YYYY-MM-DD), e.g. {"action":"setControl","control":"Order-Date","min":"2023-01-01","max":"2023-12-31"}',
  clearControl: 'clearControl — {"action":"clearControl","control":"Region"} (resets the control to empty)',
}

export function authorWritebackKinds(state: SigmaState, ceiling: AdminCeiling = getCachedCeiling()): WritebackKind[] {
  if (!effectiveSettings(state, ceiling).writeback || !boundControls(state).length) return []
  return WRITEBACK_KINDS.filter((k) => ceiling.writebackKinds.includes(k))
}

export function writebackPreamble(kinds: readonly WritebackKind[]): string {
  if (!kinds.length) return ''
  return (
    'You may change a workbook control by emitting a fenced sigma-action JSON block ' +
    `with one of: ${kinds.join(', ')}. One JSON object per block, naming a control from the Controls list. ` +
    'A control changes only when you emit the block; never say a control was changed without one. ' +
    `Shapes: ${kinds.map((k) => ACTION_SCHEMAS[k]).join('; ')}.`
  )
}

export function buildContextPreamble(state: SigmaState = getState(), ceiling: AdminCeiling = getCachedCeiling()): string {
  const s = effectiveSettings(state, ceiling)
  const controls = boundControls(state)
  const known = new Set(controls.map((c) => c.slot))
  const waiting = CONTROL_SLOTS.filter((slot) => state.config[slot] && !known.has(slot))
  const parts = [describeSchema(state), describeControls(controls)]
  if (waiting.length) parts.push(`Controls not yet received from Sigma: ${waiting.join(', ')}.`)
  if (s.notes) parts.push(`Notes: ${s.notes}`)
  const head = parts.filter(Boolean).join(' ')
  const out = head ? `Context — the user is viewing a Sigma workbook. ${head}` : ''
  const csv = s.includeData ? summaryCsv(state, s.maxRows) : ''
  return [out, csv].filter(Boolean).join('\n')
}

export function buildFullPreamble(): string {
  const state = getState()
  const ceiling = getCachedCeiling()
  debug('preamble', { writeback: effectiveSettings(state, ceiling).writeback, ceilingWriteback: ceiling.allowWriteback, kinds: authorWritebackKinds(state, ceiling), controls: boundControls(state).length, rows: rowCount(state) })
  return [buildContextPreamble(state), writebackPreamble(authorWritebackKinds(state))].filter(Boolean).join('\n')
}
