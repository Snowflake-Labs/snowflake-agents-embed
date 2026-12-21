import type { AdminCeiling } from './adminCeiling.js'
import { getContextConfig } from './context.js'

export const WRITEBACK_KINDS = ['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks'] as const
export type WritebackKind = (typeof WRITEBACK_KINDS)[number]

export type RangeBound = string | number

export interface TableauAction {
  action: WritebackKind
  worksheet?: string
  field?: string
  values?: string[]
  /** Range filter bounds: numbers, or ISO `YYYY-MM-DD` dates. */
  range?: { min?: RangeBound; max?: RangeBound }
  parameter?: string
  value?: string
}

/** The write-back slice of the admin ceiling that action parsing needs. */
export type WritebackCeiling = Pick<AdminCeiling, 'allowWriteback' | 'writebackKinds'>

export type ParseResult =
  | { ok: true; action: TableauAction }
  | { ok: false; error: string }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function parseBound(v: unknown): RangeBound | undefined | null {
  if (v == null || v === '') return undefined
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const s = v.trim()
    if (ISO_DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))) return s
    if (s !== '' && Number.isFinite(Number(s))) return Number(s)
  }
  return null
}

function parseRange(raw: unknown): TableauAction['range'] | string | undefined {
  if (raw == null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'range must be an object with min and/or max.'
  const r = raw as Record<string, unknown>
  const min = parseBound(r.min)
  const max = parseBound(r.max)
  if (min === null || max === null) return 'range bounds must be numbers or YYYY-MM-DD dates.'
  if (min === undefined && max === undefined) return 'range needs min or max.'
  if (min !== undefined && max !== undefined && typeof min !== typeof max) {
    return 'range min and max must both be dates or both be numbers.'
  }
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
}

export function parseTableauAction(raw: string, ceiling: WritebackCeiling, authorKinds: WritebackKind[]): ParseResult {
  if (!ceiling.allowWriteback) return { ok: false, error: 'Write-back is disabled by the admin ceiling.' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'Invalid tableau-action JSON.' }
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'Invalid tableau-action JSON.' }
  const rec = parsed as Record<string, unknown>
  const action = rec.action
  if (typeof action !== 'string' || !(WRITEBACK_KINDS as readonly string[]).includes(action)) {
    return { ok: false, error: 'Unsupported tableau-action.' }
  }
  const kind = action as WritebackKind
  if (!ceiling.writebackKinds.includes(kind) || !authorKinds.includes(kind)) {
    return { ok: false, error: `Action "${kind}" is not allowed.` }
  }
  const range = parseRange(rec.range)
  if (typeof range === 'string') return { ok: false, error: range }
  const values = Array.isArray(rec.values)
    ? rec.values.map(String)
    : typeof rec.value === 'string' && kind !== 'changeParameter' ? [rec.value] : undefined
  return {
    ok: true,
    action: {
      action: kind,
      worksheet: typeof rec.worksheet === 'string' ? rec.worksheet : undefined,
      field: typeof rec.field === 'string' ? rec.field : undefined,
      values,
      ...(range ? { range } : {}),
      parameter: typeof rec.parameter === 'string' ? rec.parameter : undefined,
      value: rec.value != null && kind === 'changeParameter' ? String(rec.value) : undefined,
    },
  }
}

/** Lower-cased field name with any `AGG(...)` / `SUM(...)` wrapper removed. */
function fieldKey(name: string): string {
  const s = name.trim().toLowerCase()
  const m = /^[a-z]+\((.*)\)$/.exec(s)
  return m ? m[1].trim() : s
}

function filterFieldName(f: any): string {
  return String(f?.fieldName ?? f?.field?.name ?? '')
}

function sameField(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase() || fieldKey(a) === fieldKey(b)
}

function isRange(f: any): boolean {
  return String(f?.filterType ?? '').toLowerCase() === 'range'
}

interface FilterHit { sheet: any; filter: any }

async function sheetFilterHits(sheets: any[], field: string): Promise<FilterHit[]> {
  const hits: FilterHit[] = []
  for (const sheet of sheets) {
    if (typeof sheet.getFiltersAsync !== 'function') continue
    const filters = (await sheet.getFiltersAsync().catch(() => [])) ?? []
    const filter = filters.find((f: any) => sameField(filterFieldName(f), field))
    if (filter) hits.push({ sheet, filter })
  }
  return hits
}

async function dashboardFilter(dashboard: any, field: string): Promise<any | undefined> {
  if (typeof dashboard.getFiltersAsync !== 'function') return undefined
  const filters = (await dashboard.getFiltersAsync().catch(() => [])) ?? []
  return filters.find((f: any) => sameField(filterFieldName(f), field))
}

/** Sheets whose data sources expose `field`; returns the canonical field name and data type Tableau uses. */
async function sheetsWithField(sheets: any[], field: string): Promise<{ sheets: any[]; name?: string; dataType?: string }> {
  const out: any[] = []
  let name: string | undefined
  let dataType: string | undefined
  for (const sheet of sheets) {
    if (typeof sheet.getDataSourcesAsync !== 'function') continue
    const sources = (await sheet.getDataSourcesAsync().catch(() => [])) ?? []
    const hit = sources.flatMap((ds: any) => ds.fields ?? []).find((f: any) => sameField(String(f.name ?? ''), field))
    if (hit) {
      out.push(sheet)
      name ??= String(hit.name)
      dataType ??= hit.dataType == null ? undefined : String(hit.dataType).toLowerCase()
    }
  }
  return { sheets: out, name, dataType }
}

function isDateType(dataType: string | undefined): boolean {
  return dataType === 'date' || dataType === 'date-time' || dataType === 'datetime'
}

const DOMAIN_PREVIEW = 20

function domainList(values: string[]): string {
  const shown = values.slice(0, DOMAIN_PREVIEW).join(', ')
  return values.length > DOMAIN_PREVIEW ? `${shown}, …` : shown
}

async function domainOf(filter: any): Promise<Array<{ value: string; shown: string }> | undefined> {
  if (typeof filter?.getDomainAsync !== 'function') return undefined
  const domain = await filter.getDomainAsync('database').catch(() => undefined)
  if (!Array.isArray(domain?.values)) return undefined
  return domain.values.map((v: any) => ({ value: String(v.value ?? v.formattedValue), shown: String(v.formattedValue ?? v.value) }))
}

/**
 * Map requested values onto the filter's domain (case-insensitive). Tableau accepts values
 * outside the domain and filters every mark out, which empties the dashboard.
 */
async function canonicalValues(filter: any, field: string, values: string[]): Promise<string[]> {
  const domain = await domainOf(filter)
  if (!domain) return values
  const out: string[] = []
  const missing: string[] = []
  for (const v of values) {
    const want = v.trim().toLowerCase()
    const hit = domain.find((d) => d.value.toLowerCase() === want || d.shown.toLowerCase() === want)
    if (hit) out.push(hit.value)
    else missing.push(v)
  }
  if (!out.length) {
    throw new Error(`No ${field} value matches ${missing.join(', ')}. Valid values: ${domainList(domain.map((d) => d.shown))}.`)
  }
  return out
}

/** Applied values of `field` on `sheet` after a write, or undefined when the host cannot say. */
async function appliedOn(sheet: any, field: string): Promise<{ filter: any; values: string[] } | undefined> {
  if (typeof sheet.getFiltersAsync !== 'function') return undefined
  const filters = (await sheet.getFiltersAsync().catch(() => [])) ?? []
  const filter = filters.find((f: any) => sameField(filterFieldName(f), field))
  if (!filter || !Array.isArray(filter.appliedValues) || filter.isAllSelected) return undefined
  return { filter, values: filter.appliedValues.map((v: any) => String(v.formattedValue ?? v.value)) }
}

function toTableauBound(v: RangeBound | undefined): Date | number | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'number') return v
  return new Date(`${v}T00:00:00Z`)
}

function describeRange(r: NonNullable<TableauAction['range']>): string {
  if (r.min !== undefined && r.max !== undefined) return `${r.min} to ${r.max}`
  return r.min !== undefined ? `from ${r.min}` : `up to ${r.max}`
}

function names(sheets: any[]): string {
  return sheets.map((s) => s.name).join(', ')
}

async function applyFilter(t: any, dashboard: any, action: TableauAction): Promise<string> {
  const field = action.field?.trim()
  if (!field) throw new Error('applyFilter requires a field name.')
  let values = (action.values ?? []).filter((v) => v !== '')
  const range = action.range
  if (!range && !values.length) {
    throw new Error(`applyFilter on "${field}" needs values (categorical) or range (dates and measures).`)
  }
  const all: any[] = dashboard.worksheets ?? []
  const scoped = action.worksheet ? all.filter((s) => s.name === action.worksheet) : all
  if (action.worksheet && !scoped.length) throw new Error(`Unknown worksheet "${action.worksheet}".`)

  const hits = await sheetFilterHits(scoped, field)
  const dashFilter = await dashboardFilter(dashboard, field)
  const existingIsRange = hits.some((h) => isRange(h.filter)) || isRange(dashFilter)

  // getFiltersAsync omits date-range quick filters, so also check the field's data type.
  const fieldInfo = !range && !existingIsRange ? await sheetsWithField(scoped, field) : undefined
  if (!range && isDateType(fieldInfo?.dataType)) {
    throw new Error(`"${fieldInfo?.name ?? field}" is a date field, so it is a range filter; send "range": {"min": "YYYY-MM-DD", "max": …} instead of values.`)
  }

  if (range || existingIsRange) {
    if (!range) {
      throw new Error(`"${field}" is a range filter; send "range": {"min": …, "max": …} instead of values.`)
    }
    let targets = hits.map((h) => h.sheet)
    let name = hits[0] ? filterFieldName(hits[0].filter) : dashFilter ? filterFieldName(dashFilter) : undefined
    if (!targets.length) {
      const found = await sheetsWithField(scoped, field)
      targets = found.sheets
      name ??= found.name
    }
    if (!targets.length) throw new Error(`No worksheet has a field named "${field}".`)
    const options = { min: toTableauBound(range.min), max: toTableauBound(range.max) }
    if (options.min === undefined) delete options.min
    if (options.max === undefined) delete options.max
    for (const sheet of targets) {
      await sheet.applyRangeFilterAsync(name ?? field, options)
    }
    return `Filter ${name ?? field} set ${describeRange(range)} on ${names(targets)}.`
  }

  const updateType = t?.FilterUpdateType?.Replace ?? 'replace'
  const toDashboard = async (name: string): Promise<string | undefined> => {
    if (typeof dashboard.applyFilterAsync !== 'function') return undefined
    try {
      await dashboard.applyFilterAsync(name, values, updateType)
      return `Filter ${name} = ${values.join(', ')} applied on the dashboard.`
    } catch { return undefined /* not a dashboard filter — try worksheets */ }
  }
  // dashboard.applyFilterAsync is categorical-only and accepts unknown fields silently, so only
  // use it when the dashboard reports owning the filter (or the host cannot list filters at all).
  const known = dashFilter ?? hits[0]?.filter
  if (known) values = await canonicalValues(known, field, values)
  if (dashFilter && !action.worksheet) {
    const done = await toDashboard(filterFieldName(dashFilter) || field)
    if (done) return done
  }
  let targets = hits.map((h) => ({ sheet: h.sheet, name: filterFieldName(h.filter) || field }))
  if (!targets.length) {
    const found = fieldInfo ?? await sheetsWithField(scoped, field)
    targets = found.sheets.map((sheet) => ({ sheet, name: found.name ?? field }))
  }
  if (!targets.length) {
    // Older hosts without filter/data source listing: trust the named sheet or the dashboard.
    const named = action.worksheet ? scoped[0] : undefined
    if (named && typeof named.getFiltersAsync !== 'function' && typeof named.getDataSourcesAsync !== 'function') {
      await named.applyFilterAsync(field, values, updateType)
      return `Filter ${field} = ${values.join(', ')} applied on ${named.name}.`
    }
    if (!action.worksheet && typeof dashboard.getFiltersAsync !== 'function'
      && !scoped.some((s) => typeof s.getFiltersAsync === 'function' || typeof s.getDataSourcesAsync === 'function')) {
      const done = await toDashboard(field)
      if (done) return done
    }
    throw new Error(`No dashboard or worksheet filter named "${field}".`)
  }
  for (const { sheet, name } of targets) {
    await sheet.applyFilterAsync(name, values, updateType)
  }
  if (!known) {
    // A new filter has no domain to check up front; verify afterwards and undo a filter that matches nothing.
    // Tableau matches values case-sensitively, so re-apply with the domain's spelling when it dropped any.
    const after = await appliedOn(targets[0].sheet, targets[0].name)
    const domain = after ? await domainOf(after.filter) : undefined
    const want = new Set(values.map((v) => v.trim().toLowerCase()))
    const mapped = domain?.filter((d) => want.has(d.value.toLowerCase()) || want.has(d.shown.toLowerCase())).map((d) => d.value)
    if (after && !(mapped ?? after.values).length) {
      for (const { sheet, name } of targets) await sheet.clearFilterAsync?.(name)
      const hint = domain?.length ? ` Valid values: ${domainList(domain.map((d) => d.shown))}.` : ''
      throw new Error(`No ${targets[0].name} value matches ${values.join(', ')}; dashboard unchanged.${hint}`)
    }
    if (after && mapped && mapped.length > after.values.length) {
      for (const { sheet, name } of targets) await sheet.applyFilterAsync(name, mapped, updateType)
      values = mapped
    } else if (after) values = after.values
  }
  return `Filter ${targets[0].name} = ${values.join(', ')} applied on ${names(targets.map((x) => x.sheet))}.`
}

async function clearFilter(dashboard: any, action: TableauAction): Promise<string> {
  const field = action.field?.trim()
  if (!field) throw new Error('clearFilter requires a field name.')
  const all: any[] = dashboard.worksheets ?? []
  const scoped = action.worksheet ? all.filter((s) => s.name === action.worksheet) : all
  const hits = await sheetFilterHits(scoped, field)
  let targets = hits.map((h) => ({ sheet: h.sheet, name: filterFieldName(h.filter) }))
  if (!targets.length && !action.worksheet && (await dashboardFilter(dashboard, field))) {
    // Dashboard-level filters are not listed per sheet; clearing on any sheet that uses the field resets it.
    const found = await sheetsWithField(all, field)
    targets = found.sheets.map((sheet) => ({ sheet, name: found.name ?? field }))
  }
  if (!targets.length) {
    // Older hosts without getFiltersAsync: clear on the named sheet.
    const named = action.worksheet ? scoped[0] : undefined
    if (named && typeof named.getFiltersAsync !== 'function') {
      await named.clearFilterAsync(field)
      return `Filter ${field} cleared on ${named.name}.`
    }
    throw new Error(`No filter named "${field}" to clear.`)
  }
  for (const { sheet, name } of targets) {
    await sheet.clearFilterAsync(name || field)
  }
  return `Filter ${field} cleared on ${names(targets.map((x) => x.sheet))}.`
}

async function sheetHasColumn(sheet: any, field: string): Promise<boolean> {
  if (typeof sheet.getSummaryColumnsInfoAsync !== 'function') return false
  const cols = (await sheet.getSummaryColumnsInfoAsync().catch(() => [])) ?? []
  return cols.some((c: any) => sameField(String(c.fieldName ?? ''), field))
}

async function selectMarks(t: any, dashboard: any, action: TableauAction): Promise<string> {
  const field = action.field?.trim()
  if (!field) throw new Error('selectMarks requires a field name.')
  const values = (action.values ?? []).filter((v) => v !== '')
  if (!values.length) throw new Error('selectMarks needs values.')
  const all: any[] = dashboard.worksheets ?? []
  let ws = action.worksheet ? all.find((w) => w.name === action.worksheet) : undefined
  if (action.worksheet && !ws) throw new Error(`Unknown worksheet "${action.worksheet}".`)
  if (!ws) {
    for (const sheet of all) {
      if (await sheetHasColumn(sheet, field)) {
        ws = sheet
        break
      }
    }
  }
  if (!ws) throw new Error(`No worksheet shows "${field}"; name the worksheet to select marks on.`)
  const selectionUpdate = t?.SelectionUpdateType?.Replace ?? 'select-replace'
  await ws.selectMarksByValueAsync([{ fieldName: field, value: values }], selectionUpdate)
  if (typeof ws.getSelectedMarksAsync === 'function') {
    const marks = await ws.getSelectedMarksAsync().catch(() => undefined)
    const count = (marks?.data ?? []).reduce((n: number, t: any) => n + (t.data?.length ?? 0), 0)
    if (marks && !count) throw new Error(`No marks on ${ws.name} match ${field} = ${values.join(', ')}.`)
  }
  return `Selected ${field} = ${values.join(', ')} on ${ws.name}.`
}

/** Parses "£60,000", "7%", numeric text. `%` yields a fraction (7% → 0.07). */
function parseNumber(raw: string): number | undefined {
  const s = raw.trim()
  const pct = s.endsWith('%')
  const cleaned = s.replace(/%$/, '').replace(/[^\d.eE+-]/g, '')
  if (!cleaned || !/\d/.test(cleaned)) return undefined
  const n = Number(cleaned)
  if (!Number.isFinite(n)) return undefined
  return pct ? n / 100 : n
}

function boundNumber(v: unknown): number | undefined {
  if (v == null || v === '') return undefined
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : undefined
}

function coerceParameterValue(p: any, raw: string): string | number | boolean | Date {
  const type = String(p.dataType ?? '').toLowerCase()
  const allowable = p.allowableValues
  const kind = String(allowable?.type ?? '').toLowerCase()
  if (kind === 'list') {
    const options: any[] = allowable.allowableValues ?? []
    const want = raw.trim().toLowerCase()
    const hit = options.find((o) =>
      String(o.value ?? '').toLowerCase() === want || String(o.formattedValue ?? '').toLowerCase() === want)
      ?? (['int', 'float'].includes(type)
        ? options.find((o) => Number(o.value) === parseNumber(raw))
        : undefined)
    if (!hit) {
      const shown = options.map((o) => o.formattedValue ?? o.value).join(', ')
      throw new Error(`"${raw}" is not an allowed value for ${p.name}. Choose one of: ${shown}.`)
    }
    return hit.value
  }
  if (type === 'int' || type === 'float') {
    const n = parseNumber(raw)
    if (n === undefined) throw new Error(`${p.name} needs a number, got "${raw}".`)
    const value = type === 'int' ? Math.round(n) : n
    if (kind === 'range') {
      // Tableau reports bounds as strings and silently clamps or snaps out-of-step values.
      const min = boundNumber(allowable.minValue?.value)
      const max = boundNumber(allowable.maxValue?.value)
      const step = boundNumber(allowable.stepSize)
      if (min !== undefined && value < min) throw new Error(`${p.name} must be at least ${allowable.minValue.formattedValue ?? min}.`)
      if (max !== undefined && value > max) throw new Error(`${p.name} must be at most ${allowable.maxValue.formattedValue ?? max}.`)
      if (step !== undefined && step > 0) {
        const steps = (value - (min ?? 0)) / step
        if (Math.abs(steps - Math.round(steps)) > 1e-6) {
          const near = (min ?? 0) + Math.round(steps) * step
          throw new Error(`${p.name} moves in steps of ${step}${min !== undefined ? ` from ${min}` : ''}; the nearest allowed value is ${Number(near.toPrecision(12))}.`)
        }
      }
    }
    return value
  }
  if (type === 'bool') return /^(true|yes|1|on)$/i.test(raw.trim())
  if ((type === 'date' || type === 'date-time') && ISO_DATE.test(raw.trim())) return new Date(`${raw.trim()}T00:00:00Z`)
  return raw
}

const BLOCKED_PARAMETERS = /^(TableauServer\w*|Tableau\s?(User|Site|Server)\w*|UserName|Username)$/i

const ACTION_TIMEOUT_MS = 30_000

async function changeParameter(dashboard: any, action: TableauAction): Promise<string> {
  const name = action.parameter?.trim() ?? ''
  if (BLOCKED_PARAMETERS.test(name)) throw new Error(`Parameter ${name} is a system parameter and cannot be changed.`)
  const params = (await dashboard.getParametersAsync()) ?? []
  const p = params.find((x: any) => x.name === name)
    ?? params.find((x: any) => String(x.name).toLowerCase() === name.toLowerCase())
  if (!p) throw new Error(`Unknown parameter ${action.parameter}`)
  if (action.value == null) throw new Error(`changeParameter on ${p.name} needs a value.`)
  const value = coerceParameterValue(p, action.value)
  const result = await p.changeValueAsync(value)
  const shown = result?.formattedValue ?? (value instanceof Date ? action.value : value)
  const stored = result?.value
  if (typeof value === 'number' && stored != null && Number.isFinite(Number(stored))
    && Math.abs(Number(stored) - value) > 1e-9 * Math.max(1, Math.abs(value))) {
    throw new Error(`Tableau kept ${p.name} at ${shown} instead of ${action.value}.`)
  }
  return `Parameter ${p.name} set to ${shown}.`
}

// Actions run in emission order so a clearFilter never lands after the applyFilter that followed it.
let actionQueue: Promise<unknown> = Promise.resolve()

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Tableau did not respond in time.')), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

export function applyTableauAction(action: TableauAction): Promise<string> {
  const run = actionQueue.then(() => withTimeout(runTableauAction(action), ACTION_TIMEOUT_MS))
  actionQueue = run.catch(() => {})
  return run
}

async function runTableauAction(action: TableauAction): Promise<string> {
  const t = (globalThis as any).tableau
  const dashboard = t?.extensions?.dashboardContent?.dashboard
  if (!dashboard) throw new Error('No dashboard')
  switch (action.action) {
    case 'changeParameter': return changeParameter(dashboard, action)
    case 'applyFilter': return applyFilter(t, dashboard, action)
    case 'clearFilter': return clearFilter(dashboard, action)
    case 'selectMarks': return selectMarks(t, dashboard, action)
  }
}

export function authorWritebackKinds(): WritebackKind[] {
  return ((getContextConfig() as { writebackKinds?: WritebackKind[] }).writebackKinds) ?? [...WRITEBACK_KINDS]
}
