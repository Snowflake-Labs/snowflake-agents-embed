export type ColumnKind = 'text' | 'numeric' | 'integer' | 'bool' | 'date'
export type ColumnRole = 'fields' | 'parameters'

export interface ModelColumn {
  index: number
  name: string
  queryName: string
  role: ColumnRole
  kind: ColumnKind
  drillthrough?: boolean
  isMeasure?: boolean
  /** Table/column a filter can target; absent for measures and aggregates. */
  target?: { table: string; column: string }
}

export interface DataModel {
  columns: ModelColumn[]
  rows: unknown[][]
  /** True when Power BI has more rows than were delivered. */
  hasMore: boolean
}

export const EMPTY_MODEL: DataModel = { columns: [], rows: [], hasMore: false }

function kindOf(type: any): ColumnKind {
  if (type?.dateTime) return 'date'
  if (type?.bool) return 'bool'
  if (type?.integer) return 'integer'
  if (type?.numeric) return 'numeric'
  return 'text'
}

/** `Table.Column` -> target. Aggregates like `Sum(Table.Column)` and measures are not filterable. */
export function parseQueryName(queryName: string): { table: string; column: string } | undefined {
  if (!queryName || queryName.includes('(')) return undefined
  const dot = queryName.indexOf('.')
  if (dot <= 0 || dot === queryName.length - 1) return undefined
  return { table: queryName.slice(0, dot), column: queryName.slice(dot + 1) }
}

export function buildDataModel(dataView: any | undefined): DataModel {
  const table = dataView?.table
  if (!table?.columns) return EMPTY_MODEL
  const columns: ModelColumn[] = table.columns.map((c: any, index: number): ModelColumn => {
    const queryName = String(c.queryName ?? c.displayName ?? '')
    const isMeasure = c.isMeasure === true
    return {
      index,
      name: String(c.displayName ?? queryName),
      queryName,
      role: c.roles?.parameters && !c.roles?.fields ? 'parameters' : 'fields',
      drillthrough: c.roles?.drillthrough === true,
      kind: kindOf(c.type),
      isMeasure,
      target: isMeasure ? undefined : parseQueryName(queryName),
    }
  })
  return {
    columns,
    rows: Array.isArray(table.rows) ? table.rows : [],
    hasMore: dataView?.metadata?.segment !== undefined,
  }
}

export function findColumn(model: DataModel, name: string, role?: ColumnRole): ModelColumn | undefined {
  const want = name.trim().toLowerCase()
  return model.columns.find((c) => (!role || c.role === role) && (c.name.toLowerCase() === want || c.queryName.toLowerCase() === want))
}

export function displayValue(v: unknown): string {
  if (v == null) return ''
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v)
}

export function distinctValues(model: DataModel, col: ModelColumn): unknown[] {
  const seen = new Map<string, unknown>()
  for (const row of model.rows) {
    const v = row[col.index]
    const key = displayValue(v)
    if (key !== '' && !seen.has(key)) seen.set(key, v)
  }
  return [...seen.values()]
}
