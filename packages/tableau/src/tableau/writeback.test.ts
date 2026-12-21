import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyTableauAction, parseTableauAction, WRITEBACK_KINDS } from './writeback.js'

const ceiling = { allowWriteback: true, writebackKinds: [...WRITEBACK_KINDS] }

describe('parseTableauAction', () => {
  it('rejects invalid JSON and unknown actions', () => {
    expect(parseTableauAction('nope', ceiling, [...WRITEBACK_KINDS]).ok).toBe(false)
    expect(parseTableauAction(JSON.stringify({ action: 'dropTable' }), ceiling, [...WRITEBACK_KINDS]).ok).toBe(false)
    expect(parseTableauAction('null', ceiling, [...WRITEBACK_KINDS]).ok).toBe(false)
  })

  it('clamps to the admin ceiling and author toggles', () => {
    expect(parseTableauAction(JSON.stringify({ action: 'applyFilter' }), { allowWriteback: false, writebackKinds: ['applyFilter'] }, ['applyFilter']).ok).toBe(false)
    expect(parseTableauAction(JSON.stringify({ action: 'applyFilter' }), ceiling, ['selectMarks']).ok).toBe(false)
    expect(parseTableauAction(JSON.stringify({ action: 'applyFilter', field: 'Region', values: ['West'] }), ceiling, ['applyFilter']).ok).toBe(true)
  })
})

describe('applyTableauAction', () => {
  it('does not run Tableau APIs until called (confirm-before-apply)', async () => {
    const applyFilterAsync = vi.fn(async () => {})
    const dashboardApplyFilterAsync = vi.fn(async () => {})
    const clearFilterAsync = vi.fn(async () => {})
    const selectMarksByValueAsync = vi.fn(async () => {})
    const changeValueAsync = vi.fn(async () => {})
    ;(globalThis as any).tableau = {
      FilterUpdateType: { Replace: 'replace' },
      extensions: {
        dashboardContent: {
          dashboard: {
            applyFilterAsync: dashboardApplyFilterAsync,
            worksheets: [{ name: 'Sheet 1', applyFilterAsync, clearFilterAsync, selectMarksByValueAsync }],
            getParametersAsync: async () => [{ name: 'Top N', changeValueAsync }],
          },
        },
      },
    }
    expect(applyFilterAsync).not.toHaveBeenCalled()
    await applyTableauAction({ action: 'applyFilter', worksheet: 'Sheet 1', field: 'Region', values: ['West'] })
    expect(applyFilterAsync).toHaveBeenCalledWith('Region', ['West'], 'replace')
    expect(dashboardApplyFilterAsync).not.toHaveBeenCalled()
    await applyTableauAction({ action: 'clearFilter', worksheet: 'Sheet 1', field: 'Region' })
    await applyTableauAction({ action: 'selectMarks', worksheet: 'Sheet 1', field: 'Region', values: ['West'] })
    await applyTableauAction({ action: 'changeParameter', parameter: 'Top N', value: '10' })
    expect(clearFilterAsync).toHaveBeenCalledOnce()
    expect(selectMarksByValueAsync).toHaveBeenCalledOnce()
    expect(selectMarksByValueAsync).toHaveBeenCalledWith(
      [{ fieldName: 'Region', value: ['West'] }],
      'select-replace',
    )
    expect(changeValueAsync).toHaveBeenCalledOnce()
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'Missing', value: '1' }))
      .rejects.toThrow(/Unknown parameter/)
    delete (globalThis as any).tableau
    await expect(applyTableauAction({ action: 'applyFilter', field: 'Region' })).rejects.toThrow(/No dashboard/)
  })

  it('requires a field name and does not call Tableau without one', async () => {
    const applyFilterAsync = vi.fn(async () => {})
    ;(globalThis as any).tableau = {
      extensions: {
        dashboardContent: {
          dashboard: {
            applyFilterAsync,
            worksheets: [{ name: 'A', applyFilterAsync, getFiltersAsync: async () => [] }],
            getParametersAsync: async () => [],
          },
        },
      },
    }
    await expect(applyTableauAction({ action: 'applyFilter', values: ['Central'] })).rejects.toThrow(/field name/)
    expect(applyFilterAsync).not.toHaveBeenCalled()
    delete (globalThis as any).tableau
  })

  it('falls back only to worksheets that already have the filter', async () => {
    const applyA = vi.fn(async () => {})
    const applyB = vi.fn(async () => {})
    const applyKpi = vi.fn(async () => {})
    ;(globalThis as any).tableau = {
      extensions: {
        dashboardContent: {
          dashboard: {
            applyFilterAsync: async () => { throw new Error('not a dashboard filter') },
            worksheets: [
              { name: 'Sale Map', applyFilterAsync: applyA, getFiltersAsync: async () => [{ fieldName: 'Region' }] },
              { name: 'Total Sales', applyFilterAsync: applyKpi, getFiltersAsync: async () => [] },
              { name: 'By Segment', applyFilterAsync: applyB, getFiltersAsync: async () => [{ fieldName: 'region' }] },
            ],
            getParametersAsync: async () => [],
          },
        },
      },
    }
    await applyTableauAction({ action: 'applyFilter', field: 'Region', values: ['Central'] })
    expect(applyA).toHaveBeenCalledWith('Region', ['Central'], 'replace')
    expect(applyB).toHaveBeenCalledWith('region', ['Central'], 'replace') // canonical name the sheet reports
    expect(applyKpi).not.toHaveBeenCalled()
    delete (globalThis as any).tableau
  })
})

type FieldSpec = string | { name: string; dataType: string }

function sheet(name: string, opts: { filters?: any[]; fields?: FieldSpec[]; columns?: string[] } = {}) {
  return {
    name,
    getFiltersAsync: async () => opts.filters ?? [],
    getDataSourcesAsync: async () => [{ fields: (opts.fields ?? []).map((f) => (typeof f === 'string' ? { name: f } : f)) }],
    getSummaryColumnsInfoAsync: async () => (opts.columns ?? []).map((fieldName) => ({ fieldName })),
    applyFilterAsync: vi.fn(async () => {}),
    applyRangeFilterAsync: vi.fn(async () => {}),
    clearFilterAsync: vi.fn(async () => {}),
    selectMarksByValueAsync: vi.fn(async () => {}),
  }
}

function install(dashboard: Record<string, unknown>) {
  ;(globalThis as any).tableau = {
    FilterUpdateType: { Replace: 'replace' },
    extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [], ...dashboard } } },
  }
}

describe('applyTableauAction — Overview regressions', () => {
  afterEach(() => { delete (globalThis as any).tableau })

  it('applies the HAR Order Date payload as a range filter, never an empty categorical one', async () => {
    const raw = '{"action":"applyFilter","field":"Order Date","range":{"min":"2021-01-01"}}'
    const parsed = parseTableauAction(raw, ceiling, [...WRITEBACK_KINDS])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.action.range).toEqual({ min: '2021-01-01' })

    const map = sheet('Sale Map', { fields: ['Order Date', 'Region'] })
    const kpi = sheet('Total Sales', { fields: ['Order Date'] })
    const other = sheet('Legend', { fields: ['Segment'] })
    const dashboardApply = vi.fn(async () => {})
    install({
      applyFilterAsync: dashboardApply,
      getFiltersAsync: async () => [{ fieldName: 'Order Date', filterType: 'range' }],
      worksheets: [map, kpi, other],
    })
    const msg = await applyTableauAction(parsed.action)
    expect(dashboardApply).not.toHaveBeenCalled()
    expect(map.applyRangeFilterAsync).toHaveBeenCalledWith('Order Date', { min: new Date('2021-01-01T00:00:00Z') })
    expect(kpi.applyRangeFilterAsync).toHaveBeenCalledOnce()
    expect(other.applyRangeFilterAsync).not.toHaveBeenCalled()
    expect(msg).toMatch(/from 2021-01-01/)
  })

  it('parses range bounds and rejects bad ones', () => {
    const p = (o: unknown) => parseTableauAction(JSON.stringify(o), ceiling, [...WRITEBACK_KINDS])
    expect(p({ action: 'applyFilter', field: 'Profit', range: { min: '0', max: 0.3 } })).toMatchObject({ ok: true, action: { range: { min: 0, max: 0.3 } } })
    expect(p({ action: 'applyFilter', field: 'D', range: { min: 'yesterday' } }).ok).toBe(false)
    expect(p({ action: 'applyFilter', field: 'D', range: {} }).ok).toBe(false)
    expect(p({ action: 'applyFilter', field: 'D', range: { min: '2021-01-01', max: 5 } }).ok).toBe(false)
  })

  it('rejects applyFilter with neither values nor range', async () => {
    const dashboardApply = vi.fn(async () => {})
    install({ applyFilterAsync: dashboardApply, worksheets: [sheet('A')] })
    await expect(applyTableauAction({ action: 'applyFilter', field: 'Order Date', values: [] })).rejects.toThrow(/needs values/)
    expect(dashboardApply).not.toHaveBeenCalled()
  })

  it('refuses categorical values on a range filter', async () => {
    const dashboardApply = vi.fn(async () => {})
    install({
      applyFilterAsync: dashboardApply,
      getFiltersAsync: async () => [{ fieldName: 'Order Date', filterType: 'range' }],
      worksheets: [sheet('A', { fields: ['Order Date'] })],
    })
    await expect(applyTableauAction({ action: 'applyFilter', field: 'Order Date', values: ['2021'] })).rejects.toThrow(/range filter/)
    expect(dashboardApply).not.toHaveBeenCalled()
  })

  it('matches AGG() measure filters on worksheets', async () => {
    const a = sheet('A', { filters: [{ fieldName: 'AGG(Profit Ratio)', filterType: 'range' }] })
    install({ worksheets: [a] })
    await applyTableauAction({ action: 'applyFilter', field: 'Profit Ratio', range: { min: 0, max: 0.3 } })
    expect(a.applyRangeFilterAsync).toHaveBeenCalledWith('AGG(Profit Ratio)', { min: 0, max: 0.3 })
  })

  it('uses dashboard applyFilterAsync for a dashboard categorical filter', async () => {
    const dashboardApply = vi.fn(async () => {})
    install({
      applyFilterAsync: dashboardApply,
      getFiltersAsync: async () => [{ fieldName: 'Region', filterType: 'categorical' }],
      worksheets: [sheet('A', { filters: [{ fieldName: 'Region', filterType: 'categorical' }] })],
    })
    await applyTableauAction({ action: 'applyFilter', field: 'region', values: ['East', 'West'] })
    expect(dashboardApply).toHaveBeenCalledWith('Region', ['East', 'West'], 'replace')
  })

  it('never reports success for an unknown field (dashboard applyFilterAsync accepts anything)', async () => {
    const dashboardApply = vi.fn(async () => {})
    const a = sheet('A', { fields: ['Region'] })
    install({ applyFilterAsync: dashboardApply, getFiltersAsync: async () => [], worksheets: [a] })
    await expect(applyTableauAction({ action: 'applyFilter', field: 'Not A Field', values: ['x'] }))
      .rejects.toThrow(/No dashboard or worksheet filter named/)
    expect(dashboardApply).not.toHaveBeenCalled()
    expect(a.applyFilterAsync).not.toHaveBeenCalled()
  })

  it('adds a categorical filter on sheets that use the field when none exists yet', async () => {
    const seg = sheet('Sales by Segment', { fields: ['Segment'] })
    const map = sheet('Sale Map', { fields: ['Region'] })
    const dashboardApply = vi.fn(async () => {})
    install({ applyFilterAsync: dashboardApply, getFiltersAsync: async () => [], worksheets: [map, seg] })
    const msg = await applyTableauAction({ action: 'applyFilter', worksheet: 'Sales by Segment', field: 'segment', values: ['Consumer'] })
    expect(seg.applyFilterAsync).toHaveBeenCalledWith('Segment', ['Consumer'], 'replace')
    expect(map.applyFilterAsync).not.toHaveBeenCalled()
    expect(dashboardApply).not.toHaveBeenCalled()
    expect(msg).toMatch(/applied on Sales by Segment/)
  })

  it('clears a filter on every sheet that has it', async () => {
    const a = sheet('A', { filters: [{ fieldName: 'Region' }] })
    const b = sheet('B', { filters: [] })
    const c = sheet('C', { filters: [{ fieldName: 'Region' }] })
    install({ worksheets: [a, b, c] })
    await applyTableauAction({ action: 'clearFilter', field: 'Region' })
    expect(a.clearFilterAsync).toHaveBeenCalledWith('Region')
    expect(b.clearFilterAsync).not.toHaveBeenCalled()
    expect(c.clearFilterAsync).toHaveBeenCalledWith('Region')
    await expect(applyTableauAction({ action: 'clearFilter', field: 'Nope' })).rejects.toThrow(/No filter/)
  })

  it('clears a dashboard-level filter via sheets that use the field', async () => {
    const a = sheet('A', { fields: ['Region'] })
    const b = sheet('B', { fields: ['Segment'] })
    install({ getFiltersAsync: async () => [{ fieldName: 'Region' }], worksheets: [a, b] })
    await applyTableauAction({ action: 'clearFilter', field: 'Region' })
    expect(a.clearFilterAsync).toHaveBeenCalledWith('Region')
    expect(b.clearFilterAsync).not.toHaveBeenCalled()
  })

  it('selects marks on the first sheet that shows the field, not sheet 0', async () => {
    const map = sheet('Sale Map', { columns: ['State/Province'] })
    const seg = sheet('Sales by Segment', { columns: ['Segment', 'SUM(Sales)'] })
    install({ worksheets: [map, seg] })
    await applyTableauAction({ action: 'selectMarks', field: 'Segment', values: ['Consumer'] })
    expect(map.selectMarksByValueAsync).not.toHaveBeenCalled()
    expect(seg.selectMarksByValueAsync).toHaveBeenCalledWith([{ fieldName: 'Segment', value: ['Consumer'] }], 'select-replace')
    await expect(applyTableauAction({ action: 'selectMarks', field: 'Ship Mode', values: ['x'] })).rejects.toThrow(/No worksheet shows/)
  })

  it('coerces parameter values from formatted text', async () => {
    const change = vi.fn(async () => {})
    const param = (name: string, dataType: string, allowableValues: unknown) => ({ name, dataType, allowableValues, changeValueAsync: change })
    install({
      worksheets: [],
      getParametersAsync: async () => [
        param('Base Salary', 'int', { type: 'all' }),
        param('Churn Rate', 'float', { type: 'range', minValue: { value: 0 }, maxValue: { value: 1 } }),
        param('Sort by', 'string', { type: 'list', allowableValues: [{ value: 'Sales', formattedValue: 'Sales' }, { value: 'Profit', formattedValue: 'Profit' }] }),
      ],
    })
    await applyTableauAction({ action: 'changeParameter', parameter: 'base salary', value: '£60,000' })
    expect(change).toHaveBeenLastCalledWith(60000)
    await applyTableauAction({ action: 'changeParameter', parameter: 'Churn Rate', value: '7%' })
    expect(change).toHaveBeenLastCalledWith(0.07)
    await applyTableauAction({ action: 'changeParameter', parameter: 'Sort by', value: 'profit' })
    expect(change).toHaveBeenLastCalledWith('Profit')
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'Sort by', value: 'Margin' })).rejects.toThrow(/not an allowed value/)
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'Churn Rate', value: '2' })).rejects.toThrow(/at most/)
  })

  it('enforces string bounds and steps the way Tableau reports them, and reports a value Tableau did not keep', async () => {
    const change = vi.fn(async (v: number) => ({ value: String(v), formattedValue: String(v) }))
    install({
      worksheets: [],
      getParametersAsync: async () => [
        // Live shape: New Quota is int, range min "100000", step 25000.
        { name: 'New Quota', dataType: 'int', allowableValues: { type: 'range', minValue: { value: '100000' }, stepSize: 25000 }, changeValueAsync: change },
        { name: 'Clamped', dataType: 'int', allowableValues: { type: 'all' }, changeValueAsync: async () => ({ value: '5', formattedValue: '5' }) },
      ],
    })
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'New Quota', value: '£60,000' })).rejects.toThrow(/at least/)
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'New Quota', value: '110000' }))
      .rejects.toThrow(/steps of 25000 from 100000; the nearest allowed value is 100000/)
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'New Quota', value: '150,000' })).resolves.toMatch(/set to 150000/)
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'Clamped', value: '7' })).rejects.toThrow(/kept Clamped at 5 instead of 7/)
  })

  it('refuses categorical values on a date field even when getFiltersAsync hides its range filter', async () => {
    const dashboardApply = vi.fn(async () => {})
    const a = sheet('Sales by Segment', { fields: [{ name: 'Order Date', dataType: 'date' }] })
    install({ applyFilterAsync: dashboardApply, getFiltersAsync: async () => [], worksheets: [a] })
    await expect(applyTableauAction({ action: 'applyFilter', field: 'order date', values: ['2021'] })).rejects.toThrow(/is a date field, so it is a range filter/)
    expect(dashboardApply).not.toHaveBeenCalled()
    expect(a.applyFilterAsync).not.toHaveBeenCalled()
  })

  it('maps values onto a known filter domain and rejects values outside it', async () => {
    const dashboardApply = vi.fn(async () => {})
    const domain = { values: ['Central', 'North', 'South'].map((v) => ({ value: v, formattedValue: v })) }
    install({
      applyFilterAsync: dashboardApply,
      getFiltersAsync: async () => [{ fieldName: 'Region', filterType: 'categorical', getDomainAsync: async () => domain }],
      worksheets: [sheet('A')],
    })
    await applyTableauAction({ action: 'applyFilter', field: 'Region', values: ['north', 'West'] })
    expect(dashboardApply).toHaveBeenCalledWith('Region', ['North'], 'replace')
    dashboardApply.mockClear()
    await expect(applyTableauAction({ action: 'applyFilter', field: 'Region', values: ['West'] }))
      .rejects.toThrow(/No Region value matches West\. Valid values: Central, North, South/)
    expect(dashboardApply).not.toHaveBeenCalled()
  })

  it('undoes a new categorical filter that matches nothing', async () => {
    const seg = sheet('Sales by Segment', { fields: ['Segment'] })
    const domain = { values: ['Consumer', 'Corporate'].map((v) => ({ value: v, formattedValue: v })) }
    // The filter exists only after the apply, so the domain cannot be checked up front.
    seg.getFiltersAsync = async () => (seg.applyFilterAsync.mock.calls.length
      ? [{ fieldName: 'Segment', isAllSelected: false, appliedValues: [], getDomainAsync: async () => domain }]
      : [])
    install({ getFiltersAsync: async () => [], worksheets: [seg] })
    await expect(applyTableauAction({ action: 'applyFilter', field: 'Segment', values: ['Retail'] }))
      .rejects.toThrow(/dashboard unchanged\. Valid values: Consumer, Corporate/)
    expect(seg.applyFilterAsync).toHaveBeenCalledOnce()
    expect(seg.clearFilterAsync).toHaveBeenCalledWith('Segment')
  })

  it('re-applies a new filter with the domain spelling when Tableau drops a mis-cased value', async () => {
    const map = sheet('Sale Map', { fields: ['Region'] })
    const domain = { values: ['Central', 'North', 'South'].map((v) => ({ value: v, formattedValue: v })) }
    // Global filters are hidden until applied; Tableau then keeps only exact matches.
    map.getFiltersAsync = async () => {
      const calls = map.applyFilterAsync.mock.calls as unknown as Array<[string, string[]]>
      if (!calls.length) return []
      const kept = calls[calls.length - 1][1].filter((v) => domain.values.some((d) => d.value === v))
      return [{ fieldName: 'Region', isAllSelected: false, appliedValues: kept.map((v) => ({ value: v })), getDomainAsync: async () => domain }]
    }
    install({ getFiltersAsync: async () => [], worksheets: [map] })
    const msg = await applyTableauAction({ action: 'applyFilter', field: 'Region', values: ['north', 'South'] })
    expect(map.applyFilterAsync).toHaveBeenLastCalledWith('Region', ['North', 'South'], 'replace')
    expect(msg).toMatch(/Region = North, South applied/)
  })

  it('runs filter actions in emission order, so a clear never lands after the apply that followed it', async () => {
    const order: string[] = []
    const a = sheet('A', { filters: [{ fieldName: 'Region', filterType: 'categorical' }] })
    a.clearFilterAsync = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); order.push('clear') })
    a.applyFilterAsync = vi.fn(async () => { order.push('apply') })
    install({ getFiltersAsync: async () => [], worksheets: [a] })
    await Promise.all([
      applyTableauAction({ action: 'clearFilter', field: 'Region' }),
      applyTableauAction({ action: 'applyFilter', worksheet: 'A', field: 'Region', values: ['South'] }),
    ])
    expect(order).toEqual(['clear', 'apply'])
  })

  it('reports an error when selectMarks matches no marks', async () => {
    const map = sheet('Sale Map', { columns: ['Country/Region'] }) as any
    map.getSelectedMarksAsync = async () => ({ data: [{ data: [] }] })
    install({ worksheets: [map] })
    await expect(applyTableauAction({ action: 'selectMarks', field: 'Country/Region', values: ['Atlantis'] }))
      .rejects.toThrow(/No marks on Sale Map match/)
  })
})
