import { describe, expect, it } from 'vitest'
import { setCachedCeiling, DEFAULT_CEILING } from '@snowflake-agents-embed/chat-core/writeback'
import { installFakeVisual } from '../test/fakeVisualHost.js'
import { patchVisualState } from './visualState.js'
import { buildContextPreamble, buildFullPreamble, trimToByteBudget, writebackPreamble } from './context.js'

describe('context', () => {
  it('describes schema and flags measures', () => {
    installFakeVisual()
    const p = buildContextPreamble()
    expect(p).toContain('Region (text)')
    expect(p).toContain('Revenue (numeric, not filterable)')
    expect(p).toContain('Growth Rate (numeric, parameter)')
  })

  it('describes filters and selection', () => {
    installFakeVisual()
    patchVisualState({
      jsonFilters: [{ target: { table: 'Sales', column: 'Region' }, operator: 'In', values: ['West'] }],
      selectionCount: 2,
    })
    const p = buildContextPreamble()
    expect(p).toContain('Sales.Region = West')
    expect(p).toContain('2 marks selected')
  })

  it('omits data rows unless enabled and allowed by the ceiling', () => {
    installFakeVisual({ includeSummaryData: true })
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: false })
    expect(buildContextPreamble()).not.toContain('Data rows')
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: true, maxSummaryRows: 2 })
    const p = buildContextPreamble()
    expect(p).toContain('Data rows (2+')
    expect(p).toContain('Region,Order Date,Revenue,Growth Rate')
    expect(p.split('\n').filter((l) => l.startsWith('West') || l.startsWith('East'))).toHaveLength(2)
  })

  it('truncates to the byte budget', () => {
    const out = trimToByteBudget('x'.repeat(500), 100)
    expect(out).toContain('# truncated')
    expect(new TextEncoder().encode(out.split('\n')[0]).length).toBeLessThanOrEqual(100)
  })

  it('includes notes and the write-back hint', () => {
    installFakeVisual({ customNotes: 'FY22 sales' })
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter', 'clearFilter', 'selectMarks', 'changeParameter', 'openUrl'] })
    const full = buildFullPreamble()
    expect(full).toContain('Notes: FY22 sales')
    expect(full).toContain('powerbi-action')
    expect(full).toContain('must confirm before openUrl')
  })

  it('offers only kinds inside the admin ceiling', () => {
    installFakeVisual({})
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter'] })
    const hint = buildFullPreamble()
    expect(hint).toContain('applyFilter')
    expect(hint).not.toContain('openUrl')
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: false, writebackKinds: ['applyFilter'] })
    expect(buildFullPreamble()).not.toContain('powerbi-action')
  })

  it('returns nothing to hint when no kinds are enabled', () => {
    expect(writebackPreamble([], false)).toBe('')
  })
})
