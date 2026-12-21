import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CEILING, resetCachedCeiling, setCachedCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { servicenowShellAdapter as shell } from './shellAdapter.js'
import { resetEdgeInfo, setEdgeInfo } from './state.js'
import { applyInit, resetContext } from '../servicenow/context.js'

afterEach(() => { resetContext(); resetEdgeInfo(); resetCachedCeiling() })

describe('servicenowShellAdapter', () => {
  it('reads per-user history from the edge info at render', () => {
    setEdgeInfo({ mode: 'pat', perUserHistory: false })
    expect(shell.perUserHistory).toBe(false)
    setEdgeInfo({ mode: 'external-oauth', perUserHistory: true })
    expect(shell.perUserHistory).toBe(true)
  })
  it('follows the instance theme', () => {
    expect(shell.useTheme()).toBe('default')
    applyInit({ context: null, user: {}, settings: { allowWriteback: false, writebackKinds: [] }, theme: 'dark' })
    expect(shell.useTheme()).toBe('dark')
  })
  it('joins the record context and the allowed actions', () => {
    expect(shell.buildContextPreamble!()).toBeUndefined()
    applyInit({
      context: { table: 'incident', sysId: '0123456789abcdef0123456789abcdef', fields: {} },
      user: {},
      settings: { allowWriteback: true, writebackKinds: ['addWorkNote'] },
    })
    setCachedCeiling({ ...DEFAULT_CEILING, allowWriteback: true, writebackKinds: ['addWorkNote'] })
    const p = shell.buildContextPreamble!()!
    expect(p).toContain('[ServiceNow context]')
    expect(p).toContain('[ServiceNow actions]')
  })
})
