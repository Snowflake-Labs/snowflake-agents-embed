// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Superstore order lines from examples/superstore-360/data/orders.csv (the same rows the agent
// queries), and the setFilter semantics this page accepts from the agent.
import csv from '../../../data/orders.csv?raw'

export interface Order {
  ORDER_ID: string
  ORDER_DATE: string
  CUSTOMER_NAME: string
  SEGMENT: string
  STATE_PROVINCE: string
  REGION: string
  CATEGORY: string
  SUB_CATEGORY: string
  PRODUCT_NAME: string
  SALES: number
  QUANTITY: number
  DISCOUNT: number
  PROFIT: number
}

export type Column = keyof Order
const NUMERIC = new Set<Column>(['SALES', 'QUANTITY', 'DISCOUNT', 'PROFIT'])
export const COLUMNS: Column[] = [
  'ORDER_ID', 'ORDER_DATE', 'CUSTOMER_NAME', 'SEGMENT', 'STATE_PROVINCE', 'REGION',
  'CATEGORY', 'SUB_CATEGORY', 'PRODUCT_NAME', 'SALES', 'QUANTITY', 'DISCOUNT', 'PROFIT',
]

/** RFC 4180 enough for this file: quoted fields may hold commas and doubled quotes. */
function parseLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out
}

export const ORDERS: Order[] = (() => {
  const [head, ...lines] = csv.trim().split(/\r?\n/)
  const names = parseLine(head)
  return lines.map((line) => {
    const cells = parseLine(line)
    const row = Object.fromEntries(names.map((n, i) => [n, cells[i]]))
    return Object.fromEntries(COLUMNS.map((c) => [c, NUMERIC.has(c) ? Number(row[c]) : row[c]])) as unknown as Order
  })
})()

export const distinct = (c: Column) => [...new Set(ORDERS.map((o) => String(o[c])))].sort()

export type Filter =
  | { op: 'eq'; value: string }
  | { op: 'in'; value: string[] }
  | { op: 'range'; min?: number | string; max?: number | string }
export type Filters = Partial<Record<Column, Filter>>

/** "Sub-Category", "sub_category" and "SUB_CATEGORY" all name the same column; "State" is STATE_PROVINCE. */
export function columnFor(field: unknown): Column | undefined {
  if (typeof field !== 'string') return undefined
  const key = field.toUpperCase().replace(/[^A-Z]/g, '')
  if (key === 'STATE') return 'STATE_PROVINCE'
  if (key === 'CUSTOMER') return 'CUSTOMER_NAME'
  if (key === 'PRODUCT') return 'PRODUCT_NAME'
  return COLUMNS.find((c) => c.replace(/_/g, '') === key)
}

function matches(o: Order, c: Column, f: Filter): boolean {
  const v = o[c]
  if (f.op === 'eq') return String(v).toLowerCase() === f.value.toLowerCase()
  if (f.op === 'in') return f.value.some((x) => String(v).toLowerCase() === x.toLowerCase())
  return (f.min === undefined || v >= f.min) && (f.max === undefined || v <= f.max)
}

export const applyFilters = (filters: Filters) =>
  ORDERS.filter((o) => Object.entries(filters).every(([c, f]) => !f || matches(o, c as Column, f)))

/**
 * One setFilter action from the agent → the next filter state, or a refusal message. The page decides:
 * unknown columns, values not in the data and malformed ranges are refused, never guessed.
 */
export function reduceSetFilter(filters: Filters, a: Record<string, unknown>): { filters: Filters; message: string } | { error: string } {
  if (a.op === 'clear' && a.field === undefined) return { filters: {}, message: 'Cleared all filters' }
  const column = columnFor(a.field)
  if (!column) return { error: `This table has no column ${JSON.stringify(a.field)}.` }
  const known = NUMERIC.has(column) ? null : new Set(distinct(column).map((v) => v.toLowerCase()))
  const isKnown = (v: unknown) => typeof v === 'string' && (!known || known.has(v.toLowerCase()))
  const next = { ...filters }

  switch (a.op) {
    case 'clear':
      delete next[column]
      return { filters: next, message: `Cleared ${column}` }
    case 'eq':
      if (!isKnown(a.value)) return { error: `No ${column} ${JSON.stringify(a.value)} in these orders.` }
      next[column] = { op: 'eq', value: a.value as string }
      return { filters: next, message: `${column} = ${a.value}` }
    case 'in': {
      const values = Array.isArray(a.value) ? a.value : []
      if (!values.length || !values.every(isKnown)) return { error: `Some ${column} values are not in these orders.` }
      next[column] = { op: 'in', value: values as string[] }
      return { filters: next, message: `${column} in ${values.join(', ')}` }
    }
    case 'range': {
      const r = (a.value ?? {}) as { min?: unknown; max?: unknown }
      const [min, max] = Array.isArray(a.value) ? a.value : [r.min, r.max]
      const ok = (v: unknown) => v === undefined || v === null || (NUMERIC.has(column) ? Number.isFinite(Number(v)) : typeof v === 'string')
      if ((min == null && max == null) || !ok(min) || !ok(max)) return { error: `A ${column} range needs a min and/or max.` }
      const cast = (v: unknown) => (v == null ? undefined : NUMERIC.has(column) ? Number(v) : String(v))
      next[column] = { op: 'range', min: cast(min), max: cast(max) }
      return { filters: next, message: `${column} between ${min ?? '…'} and ${max ?? '…'}` }
    }
    default:
      return { error: `Unsupported filter op ${JSON.stringify(a.op)}.` }
  }
}

export function describe(filters: Filters): Record<string, string> {
  return Object.fromEntries(Object.entries(filters).map(([c, f]) => [c,
    f!.op === 'eq' ? f!.value : f!.op === 'in' ? f!.value.join(' | ') : `${f!.min ?? '…'} to ${f!.max ?? '…'}`]))
}
