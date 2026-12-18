import { displayValue, parseQueryName, type DataModel } from './dataModel.js'
import { authorKinds, effectiveSettings, type VisualSettings, type WritebackKind } from './settings.js'
import { getVisualState, type ViewInfo } from './visualState.js'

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

const MAX_FIELDS = 40

export function describeSchema(model: DataModel): string {
  if (!model.columns.length) return ''
  const fields = model.columns.map((c) => {
    const tag = c.role === 'parameters' ? `${c.kind}, parameter` : c.kind === 'date' ? 'date, range' : c.kind
    return `${c.name} (${tag}${c.target ? '' : ', not filterable'})`
  })
  const shown = fields.length > MAX_FIELDS ? [...fields.slice(0, MAX_FIELDS), '…'] : fields
  return `Fields: ${shown.join('; ')}.`
}

export function describeModel(model: DataModel): string {
  const tables = new Map<string, { cols: string[]; measures: string[] }>()
  for (const c of model.columns) {
    const t = c.target?.table ?? parseQueryName(c.queryName.replace(/^[A-Za-z]+\((.*)\)$/, '$1'))?.table
    if (!t) continue
    const e = tables.get(t) ?? { cols: [], measures: [] }
    ;(c.isMeasure ? e.measures : e.cols).push(c.target?.column ?? c.name)
    tables.set(t, e)
  }
  if (!tables.size) return ''
  const bits = [...tables].map(([t, e]) =>
    `${t} (${[e.cols.length ? `columns: ${e.cols.join(', ')}` : '', e.measures.length ? `measures: ${e.measures.join(', ')}` : ''].filter(Boolean).join('; ')})`)
  return `Semantic model tables in use: ${bits.join('; ')}. Relationships are not visible to this visual.`
}

const VIEW_MODES = ['view', 'edit', 'edit', 'view'] as const

export function describeReport(view: ViewInfo, locale: string, inheritedFilters: number): string {
  const bits = [`mode ${VIEW_MODES[view.viewMode ?? 0] ?? 'view'}`, `locale ${locale}`]
  if (view.viewport) bits.push(`visual size ${Math.round(view.viewport.width)}x${Math.round(view.viewport.height)}`)
  if (view.isMobile) bits.push('mobile')
  if (inheritedFilters > 0) bits.push(`${inheritedFilters} filter${inheritedFilters === 1 ? '' : 's'} inherited from the page or report`)
  return `Report: ${bits.join(', ')}.`
}

function formatOne(f: any): string | null {
  const t = f?.target
  const name = t ? [t.table, t.column].filter(Boolean).join('.') : ''
  if (!name) return null
  if (Array.isArray(f.values)) {
    const op = f.operator === 'NotIn' ? 'not in' : '='
    return f.values.length ? `${name} ${op} ${f.values.map(displayValue).join(', ')}` : null
  }
  if (Array.isArray(f.conditions)) {
    const bits = f.conditions.map((c: any) => `${c.operator} ${displayValue(c.value)}`)
    return bits.length ? `${name} ${bits.join(` ${f.logicalOperator ?? 'And'} `)}` : null
  }
  return null
}

export function describeFilters(filters: any[]): string {
  const parts = filters.flatMap((f) => (Array.isArray(f) ? f : [f])).map(formatOne).filter((x): x is string => !!x)
  return parts.length ? `Filters: ${parts.join('; ')}.` : ''
}

export function summaryCsv(model: DataModel, maxRows: number, maxBytes: number): string {
  if (!model.rows.length) return ''
  const header = model.columns.map((c) => csvEscape(c.name)).join(',')
  const body = model.rows.slice(0, maxRows).map((r) => model.columns.map((c) => csvEscape(displayValue(r[c.index]))).join(',')).join('\n')
  const capped = model.rows.length > maxRows || model.hasMore
  const csv = trimToByteBudget(`${header}\n${body}`, maxBytes)
  return `Data rows (${Math.min(model.rows.length, maxRows)}${capped ? '+' : ''}, capped to ${maxRows} rows):\n${csv}`
}

const ACTION_SCHEMAS: Record<WritebackKind, string> = {
  applyFilter:
    'applyFilter — categorical: {"action":"applyFilter","field":"Region","values":["West"]}; ' +
    'dates and numbers use range: {"action":"applyFilter","field":"Order Date","range":{"min":"2021-01-01"}} (dates YYYY-MM-DD; min or max may be omitted)',
  clearFilter: 'clearFilter — {"action":"clearFilter","field":"Region"}',
  selectMarks: 'selectMarks — {"action":"selectMarks","field":"Country","values":["United Kingdom"]} (cross-highlights other visuals)',
  changeParameter: 'changeParameter — {"action":"changeParameter","parameter":"Growth Rate","value":"7%"} (value as plain text; a what-if column bound to Parameters)',
  openUrl: 'openUrl — {"action":"openUrl","url":"https://example.com"} (https only)',
}

export function writebackPreamble(kinds: readonly WritebackKind[], promptFilter: boolean): string {
  if (!kinds.length) return ''
  const needsConfirm: WritebackKind[] = kinds.filter((k) =>
    promptFilter || k === 'openUrl')
  const confirm = needsConfirm.length ? ` The user must confirm before ${needsConfirm.join(', ')} run.` : ''
  const note = kinds.includes('applyFilter')
    ? ' applyFilter replaces a field\'s current values; use clearFilter only to reset a field.'
    : ''
  return (
    'You may propose a report change by emitting a fenced powerbi-action JSON block ' +
    `with one of: ${kinds.join(', ')}.${confirm}${note} One JSON object per block. Shapes: ${kinds.map((k) => ACTION_SCHEMAS[k]).join('; ')}.`
  )
}

export function buildContextPreamble(settings?: VisualSettings): string {
  const st = getVisualState()
  const s = effectiveSettings(settings ?? st.settings)
  const parts: string[] = []
  if (s.includeSchema) parts.push(describeSchema(st.model))
  if (s.includeFilters) parts.push(describeFilters(st.jsonFilters))
  if (s.includeSchema) parts.push(describeModel(st.model))
  if (s.includeReportContext) parts.push(describeReport(st.view, st.locale, st.jsonFilters.flat().length))
  if (s.includeSelection && st.selectionCount > 0) parts.push(`The user has ${st.selectionCount} mark${st.selectionCount === 1 ? '' : 's'} selected in this report.`)
  if (s.customNotes) parts.push(`Notes: ${s.customNotes}`)
  const head = parts.filter(Boolean).join(' ')
  const out = head ? `Context — the user is viewing a Power BI report. ${head}` : ''
  const csv = s.includeSummaryData ? summaryCsv(st.model, s.maxSummaryRows, s.maxSummaryBytes) : ''
  return [out, csv].filter(Boolean).join('\n')
}

export function buildFullPreamble(): string {
  const st = getVisualState()
  const ctx = buildContextPreamble()
  const hint = writebackPreamble(authorKinds(st.settings), st.settings.promptApplyFilter)
  return [ctx, hint].filter(Boolean).join('\n')
}
