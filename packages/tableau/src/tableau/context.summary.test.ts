import { describe, expect, it, afterEach } from 'vitest'
import {
  buildContextPreamble,
  initTableauDashboardContext,
  resetTableauDashboardContext,
  setContextConfig,
  DEFAULT_CONTEXT_CONFIG,
  trimToByteBudget,
} from './context.js'

afterEach(() => {
  resetTableauDashboardContext()
  delete (globalThis as any).tableau
})

describe('summary data', () => {
  it('caps rows and trims to the byte budget', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => [{ value: `v${i}`, formattedValue: `v${i}` }])
    ;(globalThis as any).tableau = {
      TableauEventType: {},
      extensions: {
        dashboardContent: {
          dashboard: {
            name: 'Dash',
            worksheets: [{
              name: 'Sheet 1',
              getFiltersAsync: async () => [],
              getSelectedMarksAsync: async () => ({ data: [] }),
              addEventListener: () => () => {},
              getSummaryDataReaderAsync: async () => ({
                getPageAsync: async () => ({ columns: [{ fieldName: 'Region' }], data: rows }),
                releaseAsync: async () => {},
              }),
            }],
            getParametersAsync: async () => [],
          },
        },
      },
    }
    setContextConfig({
      ...DEFAULT_CONTEXT_CONFIG,
      includeSummaryData: true,
      maxSummaryRows: 3,
      maxSummaryBytes: 40,
    })
    await initTableauDashboardContext()
    const preamble = buildContextPreamble()
    expect(preamble).toContain('Summary data (Sheet 1')
    expect(preamble).toContain('Region')
    expect((preamble.match(/v\d+/g) ?? []).length).toBeLessThanOrEqual(3)
  })

  it('trimToByteBudget appends a truncation marker', () => {
    const out = trimToByteBudget('abcdefghij'.repeat(20), 40)
    expect(out).toContain('# truncated to 40 bytes')
    expect(new TextEncoder().encode(out).length).toBeGreaterThan(40)
  })

  it('writebackPreamble gives the JSON shapes, including range for dates', async () => {
    const { writebackPreamble } = await import('./context.js')
    const text = writebackPreamble(['applyFilter', 'changeParameter'], ['Sale Map', 'Sales by Segment'])
    expect(text).toContain('"range":{"min":"2021-01-01"}')
    expect(text).toContain('"values":["West"]')
    expect(text).toContain('"parameter":')
    expect(text).not.toContain('selectMarks —')
    expect(text).toContain('Worksheets: Sale Map, Sales by Segment.')
  })

  it('writebackPreamble lists allowed kinds', async () => {
    const { writebackPreamble, getContextConfig } = await import('./context.js')
    expect(writebackPreamble([])).toBe('')
    expect(writebackPreamble(['applyFilter'])).toContain('applyFilter')
    const both = writebackPreamble(['applyFilter', 'clearFilter', 'changeParameter', 'selectMarks'])
    expect(both).toContain('runs as soon as you emit it')
    expect(both).not.toContain('must confirm')
    expect(both).toContain('emit one applyFilter')
    expect(getContextConfig().includeDashboardName).toBe(true)
  })
})
