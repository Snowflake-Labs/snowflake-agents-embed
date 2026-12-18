import { test, expect } from '@playwright/test'
import { loadRepoEnv } from './load-env.js'
import { hasEmptyCategorical, type FilterState } from './helpers/dashboard.js'
import { expectDashboardPopulated, filterSnapshot, runAction, settled } from './helpers/flow.js'

loadRepoEnv()

// Mocked agent (canned tableau-action block) against the real Overview dashboard.

const of = (filters: FilterState[], field: string) =>
  filters.filter((f) => f.fieldName.toLowerCase().replace(/^agg\((.*)\)$/, '$1') === field.toLowerCase())

test.describe('write-back: applyFilter', () => {
  test('A1 categorical: Region = North', async ({ page }) => {
    const { ui, d } = await runAction(page, { action: 'applyFilter', field: 'Region', values: ['North'] })
    expect(await settled(ui)).toMatch(/Filter Region = North applied/)
    const region = of(await d.filters(), 'Region')
    expect(region.length).toBeGreaterThan(0)
    for (const f of region) expect(f.values).toEqual(['North'])
    await expectDashboardPopulated(d)
  })

  test('A2 categorical multi-value: Region = North, South', async ({ page }) => {
    const { ui, d } = await runAction(page, { action: 'applyFilter', field: 'Region', values: ['north', 'South'] })
    expect(await settled(ui)).toMatch(/applied/)
    for (const f of of(await d.filters(), 'Region')) expect([...(f.values ?? [])].sort()).toEqual(['North', 'South'])
    await expectDashboardPopulated(d)
  })

  test('A3 open-ended date range (HAR regression): Order Date from 2021-01-01', async ({ page }) => {
    const { ui, d } = await runAction(page, { action: 'applyFilter', field: 'Order Date', range: { min: '2021-01-01' } })
    expect(await settled(ui)).toMatch(/Filter Order Date set from 2021-01-01/)
    const filters = await d.filters()
    expect(hasEmptyCategorical(filters, 'Order Date'), 'no empty categorical Order Date filter').toBe(false)
    const ranges = of(filters, 'Order Date').filter((f) => f.filterType === 'range')
    expect(ranges.length).toBeGreaterThan(0)
    for (const f of ranges) expect(String(f.min) >= '2021-01-01').toBe(true)
    await expectDashboardPopulated(d)
  })

  test('A4 bounded date range: Order Date 2021-01-01 to 2021-12-31', async ({ page }) => {
    const { ui, d } = await runAction(page, {
      action: 'applyFilter', field: 'Order Date', range: { min: '2021-01-01', max: '2021-12-31' },
    })
    expect(await settled(ui)).toMatch(/set 2021-01-01 to 2021-12-31/)
    for (const f of of(await d.filters(), 'Order Date').filter((x) => x.filterType === 'range')) {
      expect(String(f.min) >= '2021-01-01').toBe(true)
      expect(String(f.max) <= '2021-12-31').toBe(true)
    }
    await expectDashboardPopulated(d)
  })

  test('A5 measure range: Profit Ratio 0 to 0.3', async ({ page }) => {
    const { ui, d, before } = await runAction(page, { action: 'applyFilter', field: 'Profit Ratio', range: { min: 0, max: 0.3 } })
    const text = await settled(ui)
    if (!of(before, 'Profit Ratio').length && /No worksheet has a field/.test(text)) {
      test.skip(true, 'Overview has no Profit Ratio field on this site')
    }
    expect(text).toMatch(/set 0 to 0\.3/)
    const ranges = of(await d.filters(), 'Profit Ratio').filter((f) => f.filterType === 'range')
    expect(ranges.length).toBeGreaterThan(0)
    for (const f of ranges) {
      expect(Number(f.min)).toBeGreaterThanOrEqual(0)
      expect(Number(f.max)).toBeLessThanOrEqual(0.3 + 1e-9)
    }
  })

  test('A6 worksheet-scoped: Segment = Consumer on Sales by Segment', async ({ page }) => {
    const { ui, d } = await runAction(page, {
      action: 'applyFilter', worksheet: 'Sales by Segment', field: 'Segment', values: ['Consumer'],
    })
    const text = await settled(ui)
    expect(text, text).toMatch(/applied/)
    const scoped = of(await d.filters('Sales by Segment'), 'Segment')
    if (scoped.length) expect(scoped.every((f) => f.values?.join() === 'Consumer')).toBe(true)
    await expect.poll(() => d.summaryRowCount('Sales by Segment')).toBeGreaterThan(0)
  })

  test.describe('A7 rejected actions leave the dashboard unchanged', () => {
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ['empty values', { action: 'applyFilter', field: 'Region', values: [] }, /needs values .*or range/],
      ['unknown field', { action: 'applyFilter', field: 'Not A Field', values: ['x'] }, /No dashboard or worksheet filter|No worksheet has/],
      ['categorical on a date range', { action: 'applyFilter', field: 'Order Date', values: ['2021'] }, /is a range filter/],
      ['bad range bound', { action: 'applyFilter', field: 'Order Date', range: { min: 'last year' } }, /range bounds must be/],
    ]
    for (const [name, action, error] of cases) {
      test(name, async ({ page }) => {
        const { ui, d, before } = await runAction(page, action)
        await expect(ui).toHaveText(error)
        expect(filterSnapshot(await d.filters())).toEqual(filterSnapshot(before))
        expect(hasEmptyCategorical(await d.filters(), String(action.field))).toBe(false)
      })
    }
  })

  test('A7b value outside the domain (Region = West on EU Superstore) is refused, dashboard stays populated', async ({ page }) => {
    const { ui, d } = await runAction(page, { action: 'applyFilter', field: 'Region', values: ['West'] })
    await expect(ui).toHaveText(/No Region value matches West.*Valid values: .*North/)
    expect(hasEmptyCategorical(await d.filters(), 'Region')).toBe(false)
    await expectDashboardPopulated(d)
  })
})
