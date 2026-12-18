import type { WorkbookElementColumn } from '@sigmacomputing/plugin'
import type { SigmaState } from './state.js'

/** The author's chosen columns in their order, or every column of the element when none are chosen. */
export function selectedColumns(state: SigmaState): WorkbookElementColumn[] {
  const wanted = Array.isArray(state.config.columns) ? state.config.columns : []
  if (!wanted.length) return state.columns
  const byId = new Map(state.columns.map((c) => [c.id, c]))
  return wanted.map((id) => byId.get(id)).filter((c): c is WorkbookElementColumn => c !== undefined)
}

export function rowCount(state: SigmaState): number {
  return Math.max(0, ...Object.values(state.data).map((col) => (Array.isArray(col) ? col.length : 0)))
}

export function formatCell(value: unknown, columnType?: string): string {
  if (value == null) return ''
  if (columnType === 'datetime' && typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString()
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export function tableRows(state: SigmaState, columns: readonly WorkbookElementColumn[], limit: number): string[][] {
  const n = Math.min(rowCount(state), limit)
  const rows: string[][] = []
  for (let i = 0; i < n; i++) rows.push(columns.map((c) => formatCell(state.data[c.id]?.[i], c.columnType)))
  return rows
}
