import { getCachedCeiling } from './adminCeiling.js'

export interface ContextConfig {
  includeDashboardName: boolean
  includeFilters: boolean
  includeParameters: boolean
  includeSelections: boolean
  includeSummaryData: boolean
  customNotes: string
  summaryWorksheets: string[]
  maxSummaryRows: number
  maxSummaryBytes: number
  /** Agent the chat opens on (DB.SCHEMA.NAME). Empty means the server default. */
  agentFqn: string
}

export const DEFAULT_CONTEXT_CONFIG: ContextConfig = {
  includeDashboardName: true,
  includeFilters: true,
  includeParameters: true,
  includeSelections: false,
  includeSummaryData: false,
  customNotes: '',
  summaryWorksheets: [],
  maxSummaryRows: 100,
  maxSummaryBytes: 16_384,
  agentFqn: '',
}

// Same rule as cortex-server parseAgentRef: three unquoted identifier segments.
const AGENT_FQN = /^[A-Za-z_][A-Za-z0-9_$]*\.[A-Za-z_][A-Za-z0-9_$]*\.[A-Za-z_][A-Za-z0-9_$]*$/

export function isAgentFqn(v: string): boolean {
  return AGENT_FQN.test(v)
}

let config: ContextConfig = { ...DEFAULT_CONTEXT_CONFIG }
let dashboardName = ''
let filterParts: string[] = []
let fieldParts: string[] = []
let parameterParts: string[] = []
let selectionParts: string[] = []
interface SummaryTable { worksheet: string; cols: string[]; rows: string[][] }
let summaryTables: SummaryTable[] = []
let currentUserName: string | undefined
let unregisters: Array<() => void> = []

export function sanitizeContextConfig(raw: unknown): ContextConfig {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_CONTEXT_CONFIG
  const bool = (k: keyof ContextConfig) => (typeof rec[k] === 'boolean' ? (rec[k] as boolean) : (d[k] as boolean))
  const int = (k: keyof ContextConfig, max: number) => {
    const n = Number(rec[k])
    return Number.isFinite(n) ? Math.max(1, Math.min(Math.trunc(n), max)) : (d[k] as number)
  }
  const out: ContextConfig & { writebackKinds?: string[] } = {
    includeDashboardName: bool('includeDashboardName'),
    includeFilters: bool('includeFilters'),
    includeParameters: bool('includeParameters'),
    includeSelections: bool('includeSelections'),
    includeSummaryData: bool('includeSummaryData'),
    customNotes: typeof rec.customNotes === 'string' ? rec.customNotes.slice(0, 2000) : d.customNotes,
    summaryWorksheets: Array.isArray(rec.summaryWorksheets)
      ? rec.summaryWorksheets.filter((x): x is string => typeof x === 'string').slice(0, 50)
      : d.summaryWorksheets,
    maxSummaryRows: int('maxSummaryRows', 1000),
    maxSummaryBytes: int('maxSummaryBytes', 65_536),
    agentFqn: typeof rec.agentFqn === 'string' && isAgentFqn(rec.agentFqn.trim()) ? rec.agentFqn.trim() : d.agentFqn,
  }
  if (Array.isArray(rec.writebackKinds)) out.writebackKinds = rec.writebackKinds.filter((x): x is string => typeof x === 'string')
  return out
}

export function setContextConfig(next: ContextConfig): void {
  config = { ...next }
}

export function getContextConfig(): ContextConfig {
  return config
}

function clearHeld(): void {
  for (const u of unregisters) u()
  unregisters = []
  dashboardName = ''
  filterParts = []
  fieldParts = []
  parameterParts = []
  selectionParts = []
  summaryTables = []
  currentUserName = undefined
}

export function resetTableauDashboardContext(): void {
  clearHeld()
  config = { ...DEFAULT_CONTEXT_CONFIG }
}

export function getCurrentUserName(): string | undefined {
  return currentUserName
}

function tab(): any {
  return (globalThis as any).tableau
}

function rangeBound(v: any): string | null {
  const raw = v?.value
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10)
  const shown = v?.formattedValue ?? raw
  return shown == null || shown === '' ? null : String(shown)
}

function formatFilter(f: any): string | null {
  // Dashboard-action filters are plumbing, not something the user or agent sets.
  if (/^Action \(/.test(String(f.fieldName ?? '')) && f.isAllSelected) return null
  const type = String(f.filterType ?? '').toLowerCase()
  if (type === 'range') {
    // Tagged so the agent sends `range` rather than `values` for dates and measures.
    const min = rangeBound(f.minValue)
    const max = rangeBound(f.maxValue)
    if (min == null && max == null) return `${f.fieldName} = (all) (range)`
    return `${f.fieldName} = ${min ?? ''}–${max ?? ''} (range)`
  }
  if (f.isAllSelected) return `${f.fieldName} = (all)`
  const values = (f.appliedValues ?? []).map((v: any) => v.formattedValue ?? v.value).filter(Boolean)
  if (!values.length) return null
  return `${f.fieldName} = ${values.join(', ')}`
}

async function refreshFilters(dashboard: any): Promise<void> {
  if (!config.includeFilters) {
    filterParts = []
    return
  }
  const parts: string[] = []
  const seen = new Set<string>()
  const add = (f: any) => {
    const line = formatFilter(f)
    if (line && !seen.has(line)) {
      seen.add(line)
      parts.push(line)
    }
  }
  // Global and date quick filters (e.g. Order Date, Region on Overview) are not returned by
  // either getFiltersAsync; refreshFields lists those fields instead.
  if (typeof dashboard.getFiltersAsync === 'function') {
    for (const f of (await dashboard.getFiltersAsync().catch(() => [])) ?? []) add(f)
  }
  for (const ws of dashboard.worksheets ?? []) {
    const filters = await ws.getFiltersAsync()
    for (const f of filters) add(f)
  }
  filterParts = parts
}

const MAX_FIELDS = 40

function isDateField(f: any): boolean {
  const t = String(f.dataType ?? '').toLowerCase()
  return t === 'date' || t === 'date-time' || t === 'datetime'
}

/** Visible dimensions the agent can filter on, with date fields tagged so it sends `range`. */
async function refreshFields(dashboard: any): Promise<void> {
  if (!config.includeFilters) {
    fieldParts = []
    return
  }
  const seen = new Set<string>()
  const parts: string[] = []
  for (const ws of dashboard.worksheets ?? []) {
    if (typeof ws.getDataSourcesAsync !== 'function') continue
    for (const ds of (await ws.getDataSourcesAsync().catch(() => [])) ?? []) {
      for (const f of ds.fields ?? []) {
        const name = String(f.name ?? '')
        if (!name || f.isHidden || f.isGenerated || seen.has(name.toLowerCase())) continue
        if (String(f.role ?? '').toLowerCase() !== 'dimension') continue
        if (/^(Action|Tooltip) \(|^Measure (Names|Values)$/.test(name)) continue
        seen.add(name.toLowerCase())
        parts.push(isDateField(f) ? `${name} (date, range)` : name)
      }
    }
  }
  fieldParts = parts.length > MAX_FIELDS ? [...parts.slice(0, MAX_FIELDS), '…'] : parts
}

async function refreshParameters(dashboard: any): Promise<void> {
  const params = await dashboard.getParametersAsync()
  currentUserName = undefined
  const parts: string[] = []
  for (const p of params) {
    const raw = p.currentValue?.value
    const shown = p.currentValue?.formattedValue ?? raw
    if (p.name === 'TableauServerUsername') {
      if (shown && shown !== '%null%') currentUserName = String(shown)
      continue
    }
    if (!config.includeParameters) continue
    if (raw === '%null%' || shown == null || shown === '%null%') continue
    parts.push(`${p.name} = ${shown}`)
  }
  parameterParts = config.includeParameters ? parts : []
}

function formatMarks(wsName: string, collection: any): string | null {
  const tables = collection?.data ?? []
  let count = 0
  let first = ''
  for (const table of tables) {
    const cols = (table.columns ?? []).map((c: any) => c.fieldName)
    for (const row of table.data ?? []) {
      const bits = cols.map((name: string, i: number) => {
        const cell = row[i]
        return `${name} = ${cell?.formattedValue ?? cell?.value ?? ''}`
      })
      if (count === 0) first = bits.join(', ')
      count += 1
    }
  }
  if (!count) return null
  return `${wsName}: ${first} (${count} mark${count === 1 ? '' : 's'})`
}

async function refreshSelections(dashboard: any): Promise<void> {
  if (!config.includeSelections) {
    selectionParts = []
    return
  }
  const parts: string[] = []
  for (const ws of dashboard.worksheets ?? []) {
    if (typeof ws.getSelectedMarksAsync !== 'function') continue
    const marks = await ws.getSelectedMarksAsync()
    const line = formatMarks(ws.name ?? 'Sheet', marks)
    if (line) parts.push(line)
  }
  selectionParts = parts
}

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

export function trimToByteBudget(text: string, maxBytes: number): string {
  const enc = new TextEncoder()
  if (enc.encode(text).length <= maxBytes) return text
  let cut = text
  while (enc.encode(cut).length > maxBytes && cut.length > 0) {
    cut = cut.slice(0, Math.max(0, cut.length - 32))
  }
  return `${cut.trimEnd()}\n# truncated to ${maxBytes} bytes`
}

let summaryToken = 0

async function safely(fn: () => Promise<void>): Promise<void> {
  try { await fn() } catch (err) { console.error('Tableau context refresh failed', err) }
}

/** Author setting clamped by the admin ceiling. Read at build time: the ceiling can land after init. */
function effectiveSummaryRows(): number {
  const ceiling = getCachedCeiling()
  if (!config.includeSummaryData || !ceiling.allowSummaryData) return 0
  return Math.min(config.maxSummaryRows, ceiling.maxSummaryRows)
}

async function refreshSummary(dashboard: any): Promise<void> {
  const token = ++summaryToken
  if (!config.includeSummaryData) {
    summaryTables = []
    return
  }
  const wanted = new Set(config.summaryWorksheets.map((n) => n.toLowerCase()))
  const tables: SummaryTable[] = []
  for (const ws of dashboard.worksheets ?? []) {
    if (wanted.size && !wanted.has(String(ws.name ?? '').toLowerCase())) continue
    if (typeof ws.getSummaryDataReaderAsync !== 'function') continue
    const reader = await ws.getSummaryDataReaderAsync(config.maxSummaryRows)
    try {
      const page = await reader.getPageAsync(0)
      const cols = (page.columns ?? []).map((c: any) => c.fieldName ?? 'col')
      const rows: string[][] = []
      for (const row of page.data ?? []) {
        if (rows.length >= config.maxSummaryRows) break
        rows.push((row as any[]).map((cell: any) => String(cell?.formattedValue ?? cell?.value ?? '')))
      }
      tables.push({ worksheet: String(ws.name ?? ''), cols, rows })
    } finally {
      await reader.releaseAsync?.()
    }
  }
  if (token === summaryToken) summaryTables = tables
}

function summaryParts(): string[] {
  const maxRows = effectiveSummaryRows()
  if (!maxRows) return []
  return summaryTables.map(({ worksheet, cols, rows }) => {
    const header = cols.map(csvEscape).join(',')
    const body = rows.slice(0, maxRows).map((r) => r.map(csvEscape).join(',')).join('\n')
    const csv = trimToByteBudget(`${header}\n${body}`, config.maxSummaryBytes)
    return `Summary data (${worksheet}, capped to ${maxRows} rows):\n${csv}`
  })
}

export function buildContextPreamble(): string {
  const summary = summaryParts()
  if (!dashboardName && !filterParts.length && !fieldParts.length && !parameterParts.length && !selectionParts.length && !summary.length && !config.customNotes) {
    return ''
  }
  const extras: string[] = []
  if (filterParts.length) extras.push(`Filters: ${filterParts.join('; ')}.`)
  if (fieldParts.length) extras.push(`Filterable fields: ${fieldParts.join('; ')}.`)
  if (parameterParts.length) extras.push(`Parameters: ${parameterParts.join('; ')}.`)
  if (selectionParts.length) extras.push(`Selected marks: ${selectionParts.join('; ')}.`)
  if (config.customNotes) extras.push(`Notes: ${config.customNotes}`)
  let out = ''
  if (config.includeDashboardName && dashboardName) {
    out = `Context — the user is viewing the Tableau dashboard "${dashboardName}".`
  }
  if (extras.length) out = out ? `${out} ${extras.join(' ')}` : extras.join(' ')
  if (summary.length) out = out ? `${out}\n${summary.join('\n')}` : summary.join('\n')
  return out
}

const ACTION_SCHEMAS: Record<string, string> = {
  applyFilter:
    'applyFilter — categorical: {"action":"applyFilter","field":"Region","values":["West"]}; ' +
    'dates and measures (filters marked (range)) use range, never values: ' +
    '{"action":"applyFilter","field":"Order Date","range":{"min":"2021-01-01"}} or ' +
    '{"action":"applyFilter","field":"Profit Ratio","range":{"min":0,"max":0.3}} (dates are YYYY-MM-DD; min or max may be omitted)',
  clearFilter: 'clearFilter — {"action":"clearFilter","field":"Region"}',
  changeParameter: 'changeParameter — {"action":"changeParameter","parameter":"Commission Rate","value":"20"} (value as plain text; percentages as "7%")',
  selectMarks: 'selectMarks — {"action":"selectMarks","worksheet":"Sale Map","field":"Country/Region","values":["United Kingdom"]}',
}

export function writebackPreamble(kinds: string[], worksheetNames: string[] = []): string {
  if (!kinds.length) return ''
  const replaceNote = kinds.includes('applyFilter')
    ? ' applyFilter replaces the field\'s current values, so to switch a filter emit one applyFilter; use clearFilter only to reset a field to all values.'
    : ''
  const schemas = kinds.map((k) => ACTION_SCHEMAS[k]).filter(Boolean)
  const sheets = worksheetNames.length
    ? ` Worksheets: ${worksheetNames.join(', ')}. worksheet is optional; omit it to apply to every sheet that has the field.`
    : ''
  return (
    'When the user asks to change the dashboard (filter, parameter, selection), you MUST emit a fenced code block ' +
    'whose language tag is exactly tableau-action (```tableau-action) in your final answer, not only describe the change. ' +
    `Allowed actions: ${kinds.join(', ')}. Every action runs as soon as you emit it; do not ask the user to confirm.${replaceNote} ` +
    `One JSON object per block. Shapes: ${schemas.join('; ')}.${sheets}`
  )
}

export function worksheetNames(): string[] {
  const dashboard = tab()?.extensions?.dashboardContent?.dashboard
  return (dashboard?.worksheets ?? []).map((w: any) => String(w.name ?? '')).filter(Boolean)
}

export async function initTableauDashboardContext(): Promise<() => void> {
  clearHeld()
  const t = tab()
  const dashboard = t?.extensions?.dashboardContent?.dashboard
  if (!dashboard) return () => {}
  dashboardName = dashboard.name ?? ''
  const events = t.TableauEventType ?? {}
  await safely(() => refreshFilters(dashboard))
  await safely(() => refreshFields(dashboard))
  await safely(() => refreshParameters(dashboard))
  await safely(() => refreshSelections(dashboard))
  await safely(() => refreshSummary(dashboard))

  for (const ws of dashboard.worksheets ?? []) {
    if (typeof ws.addEventListener === 'function' && events.FilterChanged) {
      unregisters.push(ws.addEventListener(events.FilterChanged, () => { void safely(() => refreshFilters(dashboard)); void safely(() => refreshSummary(dashboard)) }))
    }
    if (config.includeSelections && typeof ws.addEventListener === 'function' && events.MarkSelectionChanged) {
      unregisters.push(ws.addEventListener(events.MarkSelectionChanged, () => { void safely(() => refreshSelections(dashboard)) }))
    }
  }
  const params = (await dashboard.getParametersAsync().catch(() => [])) ?? []
  for (const p of params) {
    if (typeof p.addEventListener === 'function' && events.ParameterChanged) {
      unregisters.push(p.addEventListener(events.ParameterChanged, () => { void safely(() => refreshParameters(dashboard)); void safely(() => refreshSummary(dashboard)) }))
    }
  }

  return () => {
    clearHeld()
  }
}
