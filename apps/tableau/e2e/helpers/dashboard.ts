import type { Frame, Page } from '@playwright/test'
import { workerHost } from './extension.js'

/** Plain-JSON view of a Tableau filter, read inside the extension frame. */
export interface FilterState {
  sheet: string
  fieldName: string
  filterType: string
  isAllSelected?: boolean
  values?: string[]
  min?: string | number | null
  max?: string | number | null
}

export interface ParamState {
  name: string
  dataType: string
  value: unknown
  formatted: string
  allowableType?: string
  allowable?: string[]
  min?: number
  max?: number
  step?: number
}

export function workerFrame(page: Page): Frame {
  const host = workerHost()
  const frame = page.frames().find((f) => {
    try {
      const u = f.url()
      return u.includes(host) && !u.includes('config.html')
    } catch {
      return false
    }
  })
  if (!frame) throw new Error('Extension frame not found')
  return frame
}

/** Dashboard state via the Extensions API in the extension frame (the same API the extension uses). */
export function dash(page: Page) {
  const run = <T>(fn: (arg: any) => Promise<T>, arg?: unknown) => workerFrame(page).evaluate(fn, arg)

  return {
    sheetNames: () => run<string[]>(async () => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      return (d.worksheets ?? []).map((w: any) => String(w.name))
    }),

    filters: (sheet?: string) => run<FilterState[]>(async (only?: string) => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      const out: any[] = []
      const raw = (v: any) => {
        const x = v?.value
        return x instanceof Date ? x.toISOString().slice(0, 10) : x ?? null
      }
      const push = (sheet: string, f: any) => out.push({
        sheet,
        fieldName: f.fieldName,
        filterType: String(f.filterType),
        isAllSelected: f.isAllSelected,
        values: (f.appliedValues ?? []).map((v: any) => String(v.formattedValue ?? v.value)),
        min: f.minValue ? raw(f.minValue) : undefined,
        max: f.maxValue ? raw(f.maxValue) : undefined,
      })
      // Dashboard-level (global) filters are reported under the pseudo-sheet "(dashboard)".
      if (!only && typeof d.getFiltersAsync === 'function') {
        for (const f of await d.getFiltersAsync().catch(() => [])) push('(dashboard)', f)
      }
      for (const ws of d.worksheets ?? []) {
        if (only && ws.name !== only) continue
        for (const f of await ws.getFiltersAsync()) {
          push(ws.name, f)
        }
      }
      return out
    }, sheet),

    params: () => run<ParamState[]>(async () => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      const params = await d.getParametersAsync()
      const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v))
      return params.map((p: any) => ({
        name: p.name,
        dataType: String(p.dataType),
        value: p.currentValue?.value,
        formatted: String(p.currentValue?.formattedValue ?? ''),
        allowableType: p.allowableValues?.type,
        allowable: (p.allowableValues?.allowableValues ?? []).map((v: any) => String(v.value)),
        // Tableau reports range bounds as strings ("100000"); stepSize is a number.
        min: num(p.allowableValues?.minValue?.value),
        max: num(p.allowableValues?.maxValue?.value),
        step: num(p.allowableValues?.stepSize),
      }))
    }),

    selectedMarks: (sheet: string) => run<Array<Record<string, string>>>(async (name: string) => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      const ws = d.worksheets.find((w: any) => w.name === name)
      const marks = await ws.getSelectedMarksAsync()
      const rows: Array<Record<string, string>> = []
      for (const table of marks.data ?? []) {
        const cols = table.columns.map((c: any) => c.fieldName)
        for (const row of table.data ?? []) {
          rows.push(Object.fromEntries(cols.map((c: string, i: number) => [c, String(row[i]?.formattedValue ?? row[i]?.value)])))
        }
      }
      return rows
    }, sheet),

    summaryRowCount: (sheet: string) => run<number>(async (name: string) => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      const ws = d.worksheets.find((w: any) => w.name === name)
      const reader = await ws.getSummaryDataReaderAsync(1000)
      try {
        return Number(reader.totalRowCount ?? (await reader.getPageAsync(0)).data.length)
      } finally {
        await reader.releaseAsync?.()
      }
    }, sheet),

    summaryColumns: (sheet: string) => run<string[]>(async (name: string) => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      const ws = d.worksheets.find((w: any) => w.name === name)
      const cols = await ws.getSummaryColumnsInfoAsync()
      return cols.map((c: any) => String(c.fieldName))
    }, sheet),

    dataSourceFields: (sheet: string) => run<Array<{ name: string; dataType: string; role: string }>>(async (name: string) => {
      const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
      const ws = d.worksheets.find((w: any) => w.name === name)
      const out: any[] = []
      for (const ds of await ws.getDataSourcesAsync()) {
        for (const f of ds.fields ?? []) out.push({ name: f.name, dataType: String(f.dataType), role: String(f.role) })
      }
      return out
    }, sheet),

    /** Simulate a user filter change through the API (not through the extension's write-back path). */
    applyCategoricalAsUser: (sheet: string, field: string, values: string[]) =>
      run<void>(async ({ sheet: s, field: f, values: v }: any) => {
        const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
        const ws = d.worksheets.find((w: any) => w.name === s)
        await ws.applyFilterAsync(f, v, 'replace')
      }, { sheet, field, values }),

    selectAsUser: (sheet: string, field: string, values: string[]) =>
      run<void>(async ({ sheet: s, field: f, values: v }: any) => {
        const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
        const ws = d.worksheets.find((w: any) => w.name === s)
        await ws.selectMarksByValueAsync([{ fieldName: f, value: v }], 'select-replace')
      }, { sheet, field, values }),

    changeParamAsUser: (name: string, value: string | number) =>
      run<void>(async ({ name: n, value: v }: any) => {
        const d = (globalThis as any).tableau.extensions.dashboardContent.dashboard
        const p = await d.findParameterAsync(n)
        await p.changeValueAsync(v)
      }, { name, value }),
  }
}

export type Dash = ReturnType<typeof dash>

/** True when any categorical filter on `field` restricts to nothing (the HAR regression). */
export function hasEmptyCategorical(filters: FilterState[], field: string): boolean {
  return filters.some((f) =>
    f.fieldName.toLowerCase() === field.toLowerCase()
    && f.filterType === 'categorical'
    && !f.isAllSelected
    && (f.values ?? []).every((v) => v === ''),
  )
}
