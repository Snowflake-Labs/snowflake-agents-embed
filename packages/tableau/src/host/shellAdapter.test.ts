import { afterEach, describe, expect, it, vi } from 'vitest'
import { perUserHistoryFor, tableauShellAdapter } from './shellAdapter.js'
import { DEFAULT_CEILING, setCachedCeiling } from '../tableau/adminCeiling.js'
import { DEFAULT_CONTEXT_CONFIG, resetTableauDashboardContext, setContextConfig } from '../tableau/context.js'
import { WRITEBACK_KINDS } from '../tableau/writeback.js'

vi.mock('../auth/useTableauAuth.js', () => ({
  useTableauAuth: () => ({ token: 't', ready: true, loading: false, error: null, currentUserName: 'u', onRetry: () => {} }),
}))

afterEach(() => {
  setCachedCeiling({ ...DEFAULT_CEILING })
  resetTableauDashboardContext()
})

describe('tableauShellAdapter.buildContextPreamble', () => {
  it('advertises no write-back actions under the default-deny ceiling', () => {
    expect(tableauShellAdapter.buildContextPreamble?.()).toBeUndefined()
  })

  it('advertises only kinds the admin ceiling allows', () => {
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['clearFilter'] })
    const out = tableauShellAdapter.buildContextPreamble?.() ?? ''
    expect(out).toContain('Allowed actions: clearFilter')
    expect(out).not.toContain('selectMarks')
  })

  it('advertises every ceiling kind when the author has saved none', () => {
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['applyFilter', 'clearFilter'] })
    const out = tableauShellAdapter.buildContextPreamble?.() ?? ''
    expect(out).toContain('applyFilter')
    expect(out).toContain('clearFilter')
    expect(out).not.toContain('selectMarks')
  })

  it('advertises only kinds in both the ceiling and the author settings', () => {
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: [...WRITEBACK_KINDS] })
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, writebackKinds: ['clearFilter'] } as typeof DEFAULT_CONTEXT_CONFIG)
    const out = tableauShellAdapter.buildContextPreamble?.() ?? ''
    expect(out).toContain('Allowed actions: clearFilter')
    expect(out).not.toContain('applyFilter')
  })

  it('advertises every kind when the ceiling allows all', () => {
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: [...WRITEBACK_KINDS] })
    expect(tableauShellAdapter.buildContextPreamble?.()).toContain('tableau-action')
  })
})

describe('tableauShellAdapter.useAuth', () => {
  it('offers the saved agentFqn as the default agent', () => {
    expect(tableauShellAdapter.useAuth().defaultAgentFqn).toBeUndefined()
    setContextConfig({ ...DEFAULT_CONTEXT_CONFIG, agentFqn: 'SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT' })
    expect(tableauShellAdapter.useAuth().defaultAgentFqn).toBe('SUPERSTORE.AGENTS.SUPERSTORE_360_AGENT')
  })
})

describe('perUserHistoryFor', () => {
  it.each([
    ['snowflake-oauth', true],
    ['external-oauth', true],
    ['keypair-service', false],
    ['pat', false],
    ['local-pat', false],
    [undefined, false],
  ])('%s -> %s', (mode, expected) => {
    expect(perUserHistoryFor(mode)).toBe(expected)
  })
})
