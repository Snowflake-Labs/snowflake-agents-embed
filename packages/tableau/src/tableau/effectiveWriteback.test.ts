import { afterEach, describe, expect, it } from 'vitest'
import { allowedWritebackKinds } from './effectiveWriteback.js'
import { DEFAULT_CEILING, setCachedCeiling } from './adminCeiling.js'
import { applyTableauAction } from './writeback.js'

afterEach(() => { setCachedCeiling({ ...DEFAULT_CEILING }); delete (globalThis as any).tableau })

describe('effective write-back', () => {
  it('is empty under the default ceiling and intersects with the admin ceiling', () => {
    expect(allowedWritebackKinds()).toEqual([])
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter'] })
    expect(allowedWritebackKinds()).toEqual(['applyFilter'])
  })

  it('refuses to change system parameters', async () => {
    ;(globalThis as any).tableau = { extensions: { dashboardContent: { dashboard: { getParametersAsync: async () => [] } } } }
    await expect(applyTableauAction({ action: 'changeParameter', parameter: 'TableauServerUsername', value: 'x' } as any))
      .rejects.toThrow(/system parameter/)
  })
})

import { sanitizeContextConfig } from './context.js'
describe('sanitizeContextConfig', () => {
  it('caps sizes and drops wrong types', () => {
    const c = sanitizeContextConfig({ maxSummaryRows: 1e9, includeSummaryData: 'yes', summaryWorksheets: ['a', 3] })
    expect(c.maxSummaryRows).toBe(1000)
    expect(c.includeSummaryData).toBe(false)
    expect(c.summaryWorksheets).toEqual(['a'])
  })

  it('keeps a valid agentFqn and drops anything parseAgentRef would reject', () => {
    expect(sanitizeContextConfig({ agentFqn: ' SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT ' }).agentFqn)
      .toBe('SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT')
    expect(sanitizeContextConfig({}).agentFqn).toBe('')
    for (const bad of ['A.B', 'A.B.C.D', '"a b".S.N', 'A..C', '1A.B.C', 'A.B.C;DROP', 42]) {
      expect(sanitizeContextConfig({ agentFqn: bad }).agentFqn).toBe('')
    }
  })
})
