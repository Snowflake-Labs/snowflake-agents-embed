import { describe, expect, it } from 'vitest'
import { setCachedCeiling, DEFAULT_CEILING } from '@snowflake-agents-embed/chat-core/writeback'
import { DEFAULT_SETTINGS, authorKinds, effectiveSettings, readSettings } from './settings.js'
import { buildDataModel, parseQueryName } from './dataModel.js'

describe('settings', () => {
  it('returns defaults for missing objects', () => {
    expect(readSettings(undefined)).toEqual(DEFAULT_SETTINGS)
  })

  it('reads persisted values', () => {
    const s = readSettings({
      agent: { agentFqn: ' DB.S.A ' },
      context: { includeSummaryData: true, maxSummaryRows: 50.9, customNotes: 'n' },
      writeback: { applyFilter: false, openUrl: false, promptApplyFilter: true },
    })
    expect(s).toMatchObject({ agentFqn: 'DB.S.A', includeSummaryData: true, maxSummaryRows: 50, customNotes: 'n', promptApplyFilter: true })
    expect(authorKinds(s)).toEqual(['selectMarks', 'changeParameter'])
  })

  it('clamps to the admin ceiling', () => {
    const s = readSettings({ context: { includeSummaryData: true, maxSummaryRows: 500 } })
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: false })
    expect(effectiveSettings(s).includeSummaryData).toBe(false)
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: true, maxSummaryRows: 200 })
    expect(effectiveSettings(s)).toMatchObject({ includeSummaryData: true, maxSummaryRows: 200 })
  })
})

describe('dataModel', () => {
  it('parses query names', () => {
    expect(parseQueryName('T.C')).toEqual({ table: 'T', column: 'C' })
    expect(parseQueryName('Sum(T.C)')).toBeUndefined()
    expect(parseQueryName('plain')).toBeUndefined()
  })
  it('handles empty dataviews and segments', () => {
    expect(buildDataModel(undefined).columns).toEqual([])
    expect(buildDataModel({ metadata: { segment: {} }, table: { columns: [], rows: [] } }).hasMore).toBe(true)
  })
})

describe('state and report context settings', () => {
  it('reads the saved thread id and gates report context by the ceiling', () => {
    const s = readSettings({ state: { threadId: 42 }, context: { includeReportContext: true } })
    expect(s.savedThreadId).toBe(42)
    setCachedCeiling({ ...DEFAULT_CEILING, allowSummaryData: false })
    expect(effectiveSettings(s).includeReportContext).toBe(false)
    expect(readSettings({ state: { threadId: 'x' } }).savedThreadId).toBeUndefined()
  })
})
