import { coerceParameterValue, createWritebackExtension, type WritebackRegistration } from '@snowflake-agents-embed/chat-core/writeback'
import { displayValue, distinctValues, findColumn, type ModelColumn } from './dataModel.js'
import { authorKinds, WRITEBACK_KINDS, type WritebackKind } from './settings.js'
import { getVisualState, waitForUpdate, type VisualHostLike } from './visualState.js'

export interface PowerBiAction {
  action: WritebackKind
  [field: string]: unknown
  field?: string
  values?: string[]
  range?: { min?: string | number; max?: string | number }
  parameter?: string
  value?: string
  url?: string
}

const FILTER_OBJECT = 'general'
const FILTER_PROPERTY = 'filter'
const ACTION_MERGE = 0
const ACTION_REMOVE = 1
const BASIC_SCHEMA = 'http://powerbi.com/product/schema#basic'
const ADVANCED_SCHEMA = 'http://powerbi.com/product/schema#advanced'
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const DOMAIN_PREVIEW = 20

function parseBound(v: unknown): string | number | undefined | null {
  if (v == null || v === '') return undefined
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const s = v.trim()
    if (ISO_DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))) return s
    if (s !== '' && Number.isFinite(Number(s))) return Number(s)
  }
  return null
}

function normalize(raw: Record<string, unknown>, kind: string): PowerBiAction | string {
  const out: PowerBiAction = { action: kind as WritebackKind }
  if (typeof raw.field === 'string') out.field = raw.field
  if (typeof raw.parameter === 'string') out.parameter = raw.parameter
  if (typeof raw.url === 'string') out.url = raw.url
  if (Array.isArray(raw.values)) out.values = raw.values.map(String)
  else if (typeof raw.value === 'string' && kind !== 'changeParameter') out.values = [raw.value]
  if (raw.value != null && kind === 'changeParameter') out.value = String(raw.value)
  if (raw.range != null) {
    if (typeof raw.range !== 'object' || Array.isArray(raw.range)) return 'range must be an object with min and/or max.'
    const r = raw.range as Record<string, unknown>
    const min = parseBound(r.min)
    const max = parseBound(r.max)
    if (min === null || max === null) return 'range bounds must be numbers or YYYY-MM-DD dates.'
    if (min === undefined && max === undefined) return 'range needs min or max.'
    if (min !== undefined && max !== undefined && typeof min !== typeof max) return 'range min and max must both be dates or both be numbers.'
    out.range = { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
  }
  return out
}

function requireHost() {
  const st = getVisualState()
  if (!st.host?.applyJsonFilter) throw new Error('Power BI filtering is not available in this host.')
  return { st, host: st.host }
}

function domainList(values: string[]): string {
  const shown = values.slice(0, DOMAIN_PREVIEW).join(', ')
  return values.length > DOMAIN_PREVIEW ? `${shown}, …` : shown
}

function columnFor(name: string | undefined, what: string, role?: 'fields' | 'parameters'): ModelColumn {
  if (!name?.trim()) throw new Error(`${what} requires a field name.`)
  const col = findColumn(getVisualState().model, name, role)
  if (!col) {
    const bound = getVisualState().model.columns.filter((c) => !role || c.role === role).map((c) => c.name)
    const where = role === 'parameters' ? 'the Parameters role' : 'the Fields role'
    throw new Error(`"${name}" is not bound to ${where}. ${bound.length ? `Bound: ${bound.join(', ')}.` : `Add it to ${where} first.`}`)
  }
  if (!col.target) throw new Error(`"${col.name}" is a measure and cannot be filtered.`)
  return col
}

/** Map requested values onto the column's data (case-insensitive), failing with the valid list. */
function canonicalValues(col: ModelColumn, wanted: string[]): unknown[] {
  const domain = distinctValues(getVisualState().model, col)
  const out: unknown[] = []
  const missing: string[] = []
  for (const w of wanted) {
    const lw = w.trim().toLowerCase()
    const hit = domain.find((d) => displayValue(d).toLowerCase() === lw)
    if (hit !== undefined) out.push(hit)
    else missing.push(w)
  }
  if (!out.length) {
    throw new Error(`No ${col.name} value matches ${missing.join(', ')}. Valid values: ${domainList(domain.map(displayValue))}.`)
  }
  return out
}

function basicFilter(col: ModelColumn, values: unknown[]) {
  return { $schema: BASIC_SCHEMA, target: col.target, operator: 'In', values, filterType: 1 }
}

function describeRange(r: NonNullable<PowerBiAction['range']>): string {
  if (r.min !== undefined && r.max !== undefined) return `${r.min} to ${r.max}`
  return r.min !== undefined ? `from ${r.min}` : `up to ${r.max}`
}

function advancedFilter(col: ModelColumn, range: NonNullable<PowerBiAction['range']>) {
  const conditions: Array<{ operator: string; value: unknown }> = []
  const toValue = (v: string | number) => (typeof v === 'string' ? new Date(`${v}T00:00:00Z`) : v)
  if (range.min !== undefined) conditions.push({ operator: 'GreaterThanOrEqual', value: toValue(range.min) })
  if (range.max !== undefined) conditions.push({ operator: 'LessThanOrEqual', value: toValue(range.max) })
  return { $schema: ADVANCED_SCHEMA, target: col.target, logicalOperator: 'And', conditions, filterType: 0 }
}

/**
 * The visual has one filter slot, so every write replaces all of its filters. Keep the ones this visual applied,
 * keyed by column, so a parameter change does not drop a Region filter. `options.jsonFilters` holds filters other
 * visuals apply to this one, never its own, so it cannot confirm a write.
 */
const ownFilters = new Map<string, unknown>()
const keyOf = (col: ModelColumn) => `${col.target?.table}.${col.target?.column}`

/** Test hook: forget the filters this visual applied. */
export function resetOwnFilters(): void {
  ownFilters.clear()
}

function writeFilters(host: VisualHostLike): void {
  if (ownFilters.size) host.applyJsonFilter!([...ownFilters.values()], FILTER_OBJECT, FILTER_PROPERTY, ACTION_MERGE)
  else host.applyJsonFilter!(null, FILTER_OBJECT, FILTER_PROPERTY, ACTION_REMOVE)
}

async function setFilter(col: ModelColumn, filter: unknown, summary: string): Promise<string> {
  const { host } = requireHost()
  ownFilters.set(keyOf(col), filter)
  writeFilters(host)
  // Power BI does not re-render the visual that set a filter (its own filter does not apply to it), so no update()
  // is guaranteed. The short wait only lets a pending one land before the next turn reads the report context.
  await waitForUpdate()
  return summary
}

async function applyFilter(a: PowerBiAction): Promise<string> {
  requireHost()
  const col = columnFor(a.field, 'applyFilter', 'fields')
  const values = (a.values ?? []).filter((v) => v !== '')
  if (!a.range && !values.length) throw new Error(`applyFilter on "${col.name}" needs values (categorical) or range (dates and numbers).`)
  // Replace, not merge: a new filter on a column replaces this visual's previous one on it.
  let filter: unknown
  let summary: string
  if (a.range) {
    filter = advancedFilter(col, a.range)
    summary = `Filtered ${col.name} ${describeRange(a.range)}.`
  } else {
    const canon = canonicalValues(col, values)
    filter = basicFilter(col, canon)
    summary = `Filtered ${col.name} to ${canon.map(displayValue).join(', ')}.`
  }
  return setFilter(col, filter, summary)
}

async function clearFilter(a: PowerBiAction): Promise<string> {
  const { host } = requireHost()
  const col = a.field ? columnFor(a.field, 'clearFilter', 'fields') : undefined
  if (col) ownFilters.delete(keyOf(col))
  else ownFilters.clear()
  writeFilters(host)
  return col ? `Cleared the ${col.name} filter.` : 'Cleared the filter.'
}

async function selectMarks(a: PowerBiAction): Promise<string> {
  const st = getVisualState()
  if (!st.selectionManager || !st.host?.createSelectionIdBuilder) throw new Error('Selection is not available in this host.')
  const col = columnFor(a.field, 'selectMarks', 'fields')
  const canon = canonicalValues(col, (a.values ?? []).filter((v) => v !== '')).map((v) => displayValue(v).toLowerCase())
  const ids: unknown[] = []
  st.model.rows.forEach((row, i) => {
    if (canon.includes(displayValue(row[col.index]).toLowerCase())) {
      ids.push(st.host!.createSelectionIdBuilder!().withTable(st.table, i).createSelectionId())
    }
  })
  if (!ids.length) throw new Error(`No rows match ${canon.join(', ')} in ${col.name}.`)
  await st.selectionManager.select(ids)
  return `Selected ${ids.length} mark${ids.length === 1 ? '' : 's'} in ${col.name}.`
}

async function changeParameter(a: PowerBiAction): Promise<string> {
  const { st } = requireHost()
  const col = columnFor(a.parameter, 'changeParameter', 'parameters')
  if (a.value == null || a.value === '') throw new Error('changeParameter requires a value.')
  const domain = distinctValues(st.model, col)
  const dataType = col.kind === 'integer' ? 'int' : col.kind === 'numeric' ? 'float' : col.kind === 'bool' ? 'bool' : col.kind === 'date' ? 'date' : 'string'
  const coerced = coerceParameterValue(
    { name: col.name, dataType, allowableValues: { type: 'list', allowableValues: domain.map((v) => ({ value: v, formattedValue: displayValue(v) })) } },
    a.value,
  )
  return setFilter(col, basicFilter(col, [coerced]), `Set ${col.name} to ${displayValue(coerced)}.`)
}

async function openUrl(a: PowerBiAction): Promise<string> {
  const { host, view } = getVisualState()
  if (!host?.launchUrl || view.isMobile) throw new Error('Opening links is not available in this host.')
  let u: URL
  try { u = new URL(a.url ?? '') } catch { throw new Error('openUrl needs a valid https URL.') }
  if (u.protocol !== 'https:') throw new Error('Only https links can be opened.')
  host.launchUrl(u.toString())
  return `Opened ${u.hostname}.`
}

const EXECUTORS: Record<WritebackKind, (a: PowerBiAction) => Promise<string>> = {
  applyFilter, clearFilter, selectMarks, changeParameter, openUrl,
}

export const powerBiRegistration: WritebackRegistration<PowerBiAction> = {
  fenceLanguage: 'powerbi-action',
  kinds: WRITEBACK_KINDS,
  normalize,
  execute: (a) => EXECUTORS[a.action](a),
  authorKinds: () => authorKinds(getVisualState().settings),
  autoApplyKinds: ['applyFilter', 'clearFilter', 'selectMarks', 'changeParameter'],
  promptBeforeAuto: () => getVisualState().settings.promptApplyFilter,
}

export const renderPowerBiExtension = createWritebackExtension([powerBiRegistration as WritebackRegistration])
