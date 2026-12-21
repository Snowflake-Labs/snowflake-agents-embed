import { afterEach, describe, expect, it } from 'vitest'
import {
  buildContextPreamble,
  DEFAULT_CONTEXT_CONFIG,
  initTableauDashboardContext,
  resetTableauDashboardContext,
  setContextConfig,
} from './context.js'
import { DEFAULT_CEILING, setCachedCeiling } from './adminCeiling.js'

function installDashboard(rowCount: number): void {
  const rows = Array.from({ length: rowCount }, (_, i) => [{ value: `v${i}`, formattedValue: `v${i}` }])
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
}

afterEach(() => {
  resetTableauDashboardContext()
  setCachedCeiling({ ...DEFAULT_CEILING })
  delete (globalThis as any).tableau
})

describe('summary data respects the admin ceiling', () => {
  it('drops summary data when the ceiling disallows it, even if the author enabled it', async () => {
    installDashboard(5)
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeSummaryData: true })
    await initTableauDashboardContext()
    expect(buildContextPreamble()).toContain('Summary data (Sheet 1')
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: false })
    expect(buildContextPreamble()).not.toContain('Summary data')
    expect(buildContextPreamble()).not.toMatch(/v\d/)
  })

  it('caps rows at the ceiling when the saved author value is higher', async () => {
    installDashboard(50)
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, includeSummaryData: true, maxSummaryRows: 40 })
    await initTableauDashboardContext()
    // The ceiling can land after context init (main.tsx loads it later), so it applies at build time.
    setCachedCeiling({ ...DEFAULT_CEILING, maxSummaryRows: 4 })
    const preamble = buildContextPreamble()
    expect(preamble).toContain('capped to 4 rows')
    expect((preamble.match(/v\d+/g) ?? []).length).toBe(4)
  })
})
