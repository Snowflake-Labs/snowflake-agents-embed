import { describe, expect, it } from 'vitest'
import { perUserHistoryFor } from './shellAdapter.js'
import { slackHostAdapter } from './hostAdapter.js'

describe('perUserHistoryFor', () => {
  it('is per user in the per-user modes and by default', () => {
    expect(perUserHistoryFor(undefined)).toBe(true)
    expect(perUserHistoryFor('snowflake-oauth')).toBe(true)
    expect(perUserHistoryFor('external-oauth')).toBe(true)
  })

  it('is shared in the service modes', () => {
    for (const mode of ['pat', 'keypair-service', 'local-pat']) expect(perUserHistoryFor(mode)).toBe(false)
  })
})

describe('slackHostAdapter', () => {
  it('identifies as slack', () => {
    expect(slackHostAdapter.platform).toBe('slack')
  })
})
