import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  initTableauDashboardContext,
  buildContextPreamble,
  resetTableauDashboardContext,
  getCurrentUserName,
  setContextConfig,
  DEFAULT_CONTEXT_CONFIG,
} from './context.js'

function categoricalFilter(fieldName: string, values: string[], isAllSelected = false) {
  return {
    fieldName,
    filterType: 'categorical',
    isAllSelected,
    appliedValues: values.map((v) => ({ value: v, formattedValue: v })),
  }
}

function rangeFilter(fieldName: string, min: string, max: string) {
  return {
    fieldName,
    filterType: 'range',
    minValue: { value: min, formattedValue: min },
    maxValue: { value: max, formattedValue: max },
  }
}

function parameter(name: string, value: string) {
  return {
    name,
    currentValue: { value, formattedValue: value === '%null%' ? undefined : value },
    addEventListener: () => () => { /* unregister */ },
  }
}

function worksheet(filters: unknown[], name = 'Sheet 1') {
  return {
    name,
    getFiltersAsync: async () => filters,
    getSelectedMarksAsync: async (): Promise<{ data: unknown[] }> => ({ data: [] }),
    addEventListener: (_type: string, _handler: () => void) => () => { /* unregister */ },
  }
}

function marksCollection(columns: string[], rows: string[][]) {
  return {
    data: [
      {
        columns: columns.map((fieldName) => ({ fieldName })),
        data: rows.map((row) => row.map((value) => ({ value, formattedValue: value }))),
      },
    ],
  }
}

function installTableauGlobal(dashboard: unknown) {
  ;(globalThis as any).tableau = {
    FilterType: { Categorical: 'categorical', Range: 'range' },
    TableauEventType: {
      FilterChanged: 'filter-changed',
      ParameterChanged: 'parameter-changed',
      MarkSelectionChanged: 'mark-selection-changed',
    },
    extensions: { dashboardContent: { dashboard } },
  }
}

describe('buildContextPreamble', () => {
  beforeEach(() => resetTableauDashboardContext())
  afterEach(() => { delete (globalThis as any).tableau })

  it('returns empty string when there is no dashboard context, so callers can prepend blindly', () => {
    expect(buildContextPreamble()).toBe('')
  })

  it('names the dashboard when there are no filters or parameters', async () => {
    installTableauGlobal({ name: 'Sales Overview', worksheets: [], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toBe('Context — the user is viewing the Tableau dashboard "Sales Overview".')
  })

  it('lists categorical and range filter values', async () => {
    const ws = worksheet([
      categoricalFilter('Region', ['East', 'West']),
      rangeFilter('Sales', '100', '500'),
    ])
    installTableauGlobal({ name: 'Sales Overview', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toBe(
      'Context — the user is viewing the Tableau dashboard "Sales Overview". ' +
      'Filters: Region = East, West; Sales = 100–500 (range).',
    )
  })

  it('includes dashboard-level filters, dates as ISO, deduped across sheets', async () => {
    const orderDate = {
      fieldName: 'Order Date',
      filterType: 'range',
      minValue: { value: new Date('2019-01-03T00:00:00Z'), formattedValue: '1/3/2019' },
      maxValue: { value: new Date('2022-12-30T00:00:00Z'), formattedValue: '12/30/2022' },
    }
    installTableauGlobal({
      name: 'Overview',
      getFiltersAsync: async () => [orderDate, categoricalFilter('Region', [], true)],
      worksheets: [worksheet([categoricalFilter('Region', [], true)], 'A'), worksheet([], 'B')],
      getParametersAsync: async () => [],
    })
    await initTableauDashboardContext()
    const out = buildContextPreamble()
    expect(out).toContain('Filters: Order Date = 2019-01-03–2022-12-30 (range); Region = (all).')
    expect(out.match(/Region = \(all\)/g)).toHaveLength(1)
  })

  it('lists visible dimensions as filterable fields, dates tagged range, plumbing fields skipped', async () => {
    const field = (name: string, dataType: string, extra: Record<string, unknown> = {}) => ({ name, dataType, role: 'dimension', ...extra })
    const fields = [
      field('Order Date', 'date'),
      field('Region', 'string'),
      field('region', 'string'),
      field('Country/Region', 'string'),
      field('Sales', 'float', { role: 'measure' }),
      field('Secret', 'string', { isHidden: true }),
      field('Latitude (generated)', 'float', { isGenerated: true }),
      field('Action (Region)', 'string'),
      field('Tooltip (Sales)', 'string'),
      field('Measure Names', 'string'),
    ]
    const ws = { ...worksheet([categoricalFilter('Action (Region)', [], true)], 'A'), getDataSourcesAsync: async () => [{ fields }] }
    installTableauGlobal({ name: 'Overview', worksheets: [ws, { ...ws, name: 'B' }], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    const out = buildContextPreamble()
    expect(out).toContain('Filterable fields: Order Date (date, range); Region; Country/Region.')
    expect(out).not.toContain('Action (Region)')
  })

  it('treats an all-selected categorical filter as "(all)" rather than an empty list', async () => {
    const ws = worksheet([categoricalFilter('Region', [], true)])
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toContain('Region = (all)')
  })

  it('drops a filter with no applied values (not all-selected, nothing chosen)', async () => {
    const ws = worksheet([categoricalFilter('Region', [])])
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toBe('Context — the user is viewing the Tableau dashboard "Dashboard".')
  })

  it('lists parameters and drops a %null%-valued one (Tableau\'s own sentinel for "no value")', async () => {
    installTableauGlobal({
      name: 'Dashboard',
      worksheets: [],
      getParametersAsync: async () => [parameter('Top N', '10'), parameter('Threshold', '%null%')],
    })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toBe(
      'Context — the user is viewing the Tableau dashboard "Dashboard". Parameters: Top N = 10.',
    )
  })

  it('picks up currentUserName from a TableauServerUsername parameter and ignores others', async () => {
    installTableauGlobal({
      name: 'Dashboard',
      worksheets: [],
      getParametersAsync: async () => [parameter('Top N', '10'), parameter('TableauServerUsername', 'jane.doe')],
    })
    await initTableauDashboardContext()
    expect(getCurrentUserName()).toBe('jane.doe')
  })

  it('leaves currentUserName undefined when no TableauServerUsername parameter exists', async () => {
    installTableauGlobal({
      name: 'Dashboard',
      worksheets: [],
      getParametersAsync: async () => [parameter('Top N', '10')],
    })
    await initTableauDashboardContext()
    expect(getCurrentUserName()).toBeUndefined()
  })

  it('re-fetches filters when a FilterChanged listener fires', async () => {
    const listeners: Array<() => void> = []
    let filters = [categoricalFilter('Region', ['East'])]
    const ws = {
      getFiltersAsync: async () => filters,
      addEventListener: (_type: string, handler: () => void) => { listeners.push(handler); return () => {} },
    }
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toContain('Region = East')

    filters = [categoricalFilter('Region', ['West'])]
    listeners.forEach((fn) => fn())
    await Promise.resolve()
    await Promise.resolve()
    expect(buildContextPreamble()).toContain('Region = West')
  })

  it('teardown clears held state and unregisters listeners', async () => {
    const unregistered: string[] = []
    const ws = {
      getFiltersAsync: async () => [categoricalFilter('Region', ['East'])],
      addEventListener: () => { return () => { unregistered.push('ws') } },
    }
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    const teardown = await initTableauDashboardContext()
    expect(buildContextPreamble()).not.toBe('')
    teardown()
    expect(unregistered).toEqual(['ws'])
    expect(buildContextPreamble()).toBe('')
  })

  it('no-ops outside a real dashboard zone (tableau global absent)', async () => {
    const teardown = await initTableauDashboardContext()
    expect(buildContextPreamble()).toBe('')
    expect(() => teardown()).not.toThrow()
  })

  it('omits the dashboard-name sentence when includeDashboardName is off', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeDashboardName: false })
    const ws = worksheet([categoricalFilter('Region', ['East'])])
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).not.toContain('viewing the Tableau dashboard')
    expect(buildContextPreamble()).toContain('Region = East')
  })

  it('omits filters when includeFilters is off', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeFilters: false })
    const ws = worksheet([categoricalFilter('Region', ['East'])])
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).not.toContain('Filters:')
  })

  it('omits parameters when includeParameters is off', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeParameters: false })
    installTableauGlobal({
      name: 'Dashboard',
      worksheets: [],
      getParametersAsync: async () => [parameter('Top N', '10')],
    })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).not.toContain('Parameters:')
  })

  it('appends custom notes verbatim', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, customNotes: 'Treat Q on quota basis.' })
    installTableauGlobal({ name: 'Dashboard', worksheets: [], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toContain('Notes: Treat Q on quota basis.')
  })

  it('does not call getSelectedMarksAsync when includeSelections is off', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeSelections: false })
    let called = false
    const ws = worksheet([])
    ws.getSelectedMarksAsync = async () => {
      called = true
      return { data: [] }
    }
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(called).toBe(false)
    expect(buildContextPreamble()).not.toContain('Selected marks:')
  })

  it('summarizes selected marks when includeSelections is on', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeSelections: true })
    const ws = worksheet([], 'Sales by Region')
    ws.getSelectedMarksAsync = async () => marksCollection(['Region', 'Segment'], [['West', 'Consumer']])
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toContain(
      'Selected marks: Sales by Region: Region = West, Segment = Consumer (1 mark)',
    )
  })

  it('re-fetches selections when a MarkSelectionChanged listener fires', async () => {
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeSelections: true })
    const listeners: Array<() => void> = []
    let marks = marksCollection(['Region'], [['East']])
    const ws = {
      name: 'Sheet 1',
      getFiltersAsync: async () => [],
      getSelectedMarksAsync: async () => marks,
      addEventListener: (_type: string, handler: () => void) => { listeners.push(handler); return () => {} },
    }
    installTableauGlobal({ name: 'Dashboard', worksheets: [ws], getParametersAsync: async () => [] })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toContain('Region = East')

    marks = marksCollection(['Region'], [['West']])
    listeners.forEach((fn) => fn())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(buildContextPreamble()).toContain('Region = West')
  })
})
