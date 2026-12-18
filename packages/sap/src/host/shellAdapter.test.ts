import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CEILING, resetCachedCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { sapShellAdapter as shell } from './shellAdapter.js'
import { resetEdgeInfo, setEdgeInfo } from './state.js'
import { applyInit, resetContext } from '../sap/context.js'

afterEach(() => { resetContext(); resetEdgeInfo(); resetCachedCeiling() })

describe('sapShellAdapter', () => {
  it('reads per-user history from the edge info at render', () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    expect(shell.perUserHistory).toBe(false)
    setEdgeInfo({ mode: 'external-oauth', perUserHistory: true })
    expect(shell.perUserHistory).toBe(true)
  })
  it('follows the SAP theme', () => {
    expect(shell.useTheme()).toBe('default')
    applyInit({ context: null, user: {}, settings: { allowWriteback: false, writebackKinds: [] }, theme: 'dark' })
    expect(shell.useTheme()).toBe('dark')
  })
  it('joins the object context and the allowed actions', () => {
    expect(shell.buildContextPreamble!()).toBeUndefined()
    applyInit({
      context: { semanticObject: 'SalesOrder', key: '4500000123', fields: {} },
      user: {},
      settings: { allowWriteback: true, writebackKinds: ['addNote'] },
    })
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['addNote'] })
    const p = shell.buildContextPreamble!()!
    expect(p).toContain('[SAP context]')
    expect(p).toContain('[SAP actions]')
  })
})
