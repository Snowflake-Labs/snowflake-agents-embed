import { describe, expect, it } from 'vitest'
import { perUserHistoryFor, sigmaShellAdapter } from './shellAdapter'

describe('shellAdapter', () => {
  it('keys history per user only for per-user OAuth modes', () => {
    expect(perUserHistoryFor('snowflake-oauth')).toBe(true)
    expect(perUserHistoryFor('external-oauth')).toBe(true)
    for (const m of ['keypair-service', 'pat', 'local-pat', undefined]) expect(perUserHistoryFor(m)).toBe(false)
  })

  it('returns no preamble when there is no context', () => {
    expect(sigmaShellAdapter.buildContextPreamble()).toBeUndefined()
  })

  it('uses the default theme', () => {
    expect(sigmaShellAdapter.useTheme()).toBe('default')
  })
})
