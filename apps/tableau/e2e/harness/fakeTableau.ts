/**
 * Browser-side fake of the Tableau Extensions API for the T1 harness. Installed with
 * page.addInitScript(installFakeTableau, seed) so it is self-contained: no imports, no closures.
 * State and every write call are exposed on window.__fakeTableau for specs to drive and assert.
 */

export interface FakeFilter {
  fieldName: string
  filterType: 'categorical' | 'range'
  values?: string[]
  isAllSelected?: boolean
  min?: string | number
  max?: string | number
}

export interface FakeWorksheet {
  name: string
  filters?: FakeFilter[]
  fields?: Array<{ name: string; role: 'dimension' | 'measure'; dataType?: string }>
  summary?: { columns: string[]; rows: string[][] }
  marks?: { columns: string[]; rows: string[][] }
}

export interface FakeSeed {
  dashboardName: string
  worksheets: FakeWorksheet[]
  parameters: Array<{ name: string; value: string; allowable?: string[] }>
  settings: Record<string, string>
  /** Value returned by initializeDialogAsync in config.html (the ceiling payload). */
  dialogPayload?: string
}

export interface FakeCall {
  method: string
  worksheet?: string
  args: unknown[]
}

export const DEFAULT_SEED: FakeSeed = {
  dashboardName: 'Overview',
  worksheets: [
    {
      name: 'Sale Map',
      filters: [
        { fieldName: 'Region', filterType: 'categorical', values: ['Central', 'East', 'South', 'West'], isAllSelected: true },
        { fieldName: 'Order Date', filterType: 'range', min: '2021-01-01', max: '2024-12-31' },
      ],
      fields: [
        { name: 'Region', role: 'dimension', dataType: 'string' },
        { name: 'Country/Region', role: 'dimension', dataType: 'string' },
        { name: 'Order Date', role: 'dimension', dataType: 'date' },
        { name: 'Sales', role: 'measure', dataType: 'float' },
      ],
      summary: {
        columns: ['Region', 'Sales'],
        rows: [['Central', '501239'], ['East', '678781'], ['South', '391722'], ['West', '725458']],
      },
      marks: { columns: ['Country/Region'], rows: [] },
    },
    {
      name: 'Sales by Segment',
      filters: [{ fieldName: 'Region', filterType: 'categorical', values: ['Central', 'East', 'South', 'West'], isAllSelected: true }],
      fields: [{ name: 'Segment', role: 'dimension', dataType: 'string' }],
      summary: { columns: ['Segment', 'Sales'], rows: [['Consumer', '1161401'], ['Corporate', '706146'], ['Home Office', '429653']] },
    },
  ],
  parameters: [
    { name: 'Commission Rate', value: '10%', allowable: [] },
    { name: 'TableauServerUsername', value: 'e2e.user@example.com' },
  ],
  settings: {},
}

/** Runs in the page. Keep it free of imports and outer references. */
export function installFakeTableau(seed: FakeSeed): void {
  const w = globalThis as any
  const calls: FakeCall[] = []
  const listeners = new Map<string, Set<() => void>>()
  const state = JSON.parse(JSON.stringify(seed)) as FakeSeed
  const settings: Record<string, string> = { ...state.settings }

  const on = (key: string, fn: () => void) => {
    if (!listeners.has(key)) listeners.set(key, new Set())
    listeners.get(key)!.add(fn)
    return () => listeners.get(key)?.delete(fn)
  }
  const emit = (key: string) => { for (const fn of listeners.get(key) ?? []) setTimeout(fn, 0) }

  const toFilter = (f: FakeFilter, ws: string) => f.filterType === 'range'
    ? {
        fieldName: f.fieldName, filterType: 'range', worksheetName: ws,
        minValue: { value: f.min, formattedValue: f.min == null ? null : String(f.min) },
        maxValue: { value: f.max, formattedValue: f.max == null ? null : String(f.max) },
      }
    : {
        fieldName: f.fieldName, filterType: 'categorical', worksheetName: ws,
        isAllSelected: Boolean(f.isAllSelected),
        appliedValues: (f.values ?? []).map((v) => ({ value: v, formattedValue: v })),
      }

  const findFilter = (sheet: FakeWorksheet, field: string) =>
    (sheet.filters ?? []).find((f) => f.fieldName.toLowerCase() === field.toLowerCase())

  const worksheets = state.worksheets.map((sheet) => ({
    name: sheet.name,
    getFiltersAsync: async () => (sheet.filters ?? []).map((f) => toFilter(f, sheet.name)),
    getDataSourcesAsync: async () => [{ name: 'Superstore', fields: (sheet.fields ?? []).map((f) => ({ ...f, isHidden: false, isGenerated: false })) }],
    getSummaryColumnsInfoAsync: async () => (sheet.summary?.columns ?? []).map((fieldName) => ({ fieldName })),
    getSelectedMarksAsync: async () => ({
      data: sheet.marks
        ? [{ columns: sheet.marks.columns.map((fieldName) => ({ fieldName })), data: sheet.marks.rows.map((r) => r.map((v) => ({ value: v, formattedValue: v }))) }]
        : [],
    }),
    getSummaryDataReaderAsync: async (pageRows?: number) => ({
      getPageAsync: async () => ({
        columns: (sheet.summary?.columns ?? []).map((fieldName) => ({ fieldName })),
        data: (sheet.summary?.rows ?? []).slice(0, pageRows ?? undefined).map((row) => row.map((v) => ({ value: v, formattedValue: v }))),
      }),
      releaseAsync: async () => {},
    }),
    applyFilterAsync: async (field: string, values: string[], updateType: string) => {
      calls.push({ method: 'applyFilterAsync', worksheet: sheet.name, args: [field, values, updateType] })
      const f = findFilter(sheet, field)
      if (!f) throw new Error(`Invalid field: ${field}`)
      f.values = [...values]
      f.isAllSelected = false
      emit(`filter:${sheet.name}`)
      return field
    },
    applyRangeFilterAsync: async (field: string, range: { min?: unknown; max?: unknown }) => {
      calls.push({ method: 'applyRangeFilterAsync', worksheet: sheet.name, args: [field, range] })
      const f = findFilter(sheet, field)
      if (!f) throw new Error(`Invalid field: ${field}`)
      const fmt = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : (v as string | number | undefined))
      f.min = fmt(range.min)
      f.max = fmt(range.max)
      emit(`filter:${sheet.name}`)
      return field
    },
    clearFilterAsync: async (field: string) => {
      calls.push({ method: 'clearFilterAsync', worksheet: sheet.name, args: [field] })
      const f = findFilter(sheet, field)
      if (!f) throw new Error(`Invalid field: ${field}`)
      f.isAllSelected = true
      emit(`filter:${sheet.name}`)
      return field
    },
    selectMarksByValueAsync: async (selections: unknown[], updateType: string) => {
      calls.push({ method: 'selectMarksByValueAsync', worksheet: sheet.name, args: [selections, updateType] })
      const sel = (selections as Array<{ fieldName: string; value: string[] }>)[0]
      sheet.marks = { columns: [sel.fieldName], rows: sel.value.map((v) => [v]) }
      emit(`marks:${sheet.name}`)
    },
    addEventListener: (type: string, fn: () => void) =>
      on(`${type === 'filter-changed' ? 'filter' : 'marks'}:${sheet.name}`, fn),
  }))

  const parameters = state.parameters.map((p) => ({
    name: p.name,
    get currentValue() { return { value: p.value, formattedValue: p.value } },
    allowableValues: { type: 'all', allowableValues: (p.allowable ?? []).map((v) => ({ value: v, formattedValue: v })) },
    dataType: 'string',
    changeValueAsync: async (value: unknown) => {
      calls.push({ method: 'changeValueAsync', args: [p.name, value] })
      p.value = String(value)
      emit(`param:${p.name}`)
      return { value: p.value, formattedValue: p.value }
    },
    addEventListener: (_type: string, fn: () => void) => on(`param:${p.name}`, fn),
  }))

  const dashboard = {
    name: state.dashboardName,
    worksheets,
    getParametersAsync: async () => parameters,
    getFiltersAsync: async () => [],
    applyFilterAsync: async () => { throw new Error('not a dashboard filter') },
  }

  w.tableau = {
    FilterType: { Categorical: 'categorical', Range: 'range' },
    FilterUpdateType: { Replace: 'replace', Add: 'add', Remove: 'remove', All: 'all' },
    SelectionUpdateType: { Replace: 'select-replace', Add: 'select-add', Remove: 'select-remove' },
    TableauEventType: {
      FilterChanged: 'filter-changed',
      ParameterChanged: 'parameter-changed',
      MarkSelectionChanged: 'mark-selection-changed',
    },
    extensions: {
      dashboardContent: { dashboard },
      environment: { context: 'cloud', mode: 'authoring', apiVersion: '1.17.0' },
      settings: {
        get: (k: string) => settings[k],
        getAll: () => ({ ...settings }),
        set: (k: string, v: string) => { settings[k] = v },
        erase: (k: string) => { delete settings[k] },
        saveAsync: async () => { calls.push({ method: 'settings.saveAsync', args: [{ ...settings }] }); return { ...settings } },
      },
      initializeAsync: async (menu?: Record<string, () => unknown>) => {
        w.__fakeTableau.contextMenu = menu ?? {}
        return {}
      },
      initializeDialogAsync: async () => state.dialogPayload ?? ' ',
      ui: {
        displayDialogAsync: async (url: string, payload: string) => {
          calls.push({ method: 'displayDialogAsync', args: [url, payload] })
          return 'saved'
        },
        closeDialog: (payload: string) => { calls.push({ method: 'closeDialog', args: [payload] }) },
      },
    },
  }

  w.__fakeTableau = {
    calls,
    state,
    settings,
    contextMenu: {},
    filter(worksheet: string, field: string) {
      const sheet = state.worksheets.find((s) => s.name === worksheet)
      return sheet ? findFilter(sheet, field) : undefined
    },
    param(name: string) { return state.parameters.find((p) => p.name === name)?.value },
    /** Simulate the user changing a filter in the dashboard (fires FilterChanged). */
    userSetFilter(worksheet: string, field: string, values: string[]) {
      const sheet = state.worksheets.find((s) => s.name === worksheet)
      const f = sheet && findFilter(sheet, field)
      if (!f) throw new Error(`no filter ${worksheet}/${field}`)
      f.values = values
      f.isAllSelected = false
      emit(`filter:${worksheet}`)
    },
  }
}
