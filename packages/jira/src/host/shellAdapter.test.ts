import { afterEach, describe, expect, it } from 'vitest'
import { colorModeTheme, jiraShellAdapter, perUserHistoryFor } from './shellAdapter.js'
import { resetContext } from '../jira/context.js'

afterEach(() => {
  delete document.documentElement.dataset.colorMode
  resetContext()
})

describe('jiraShellAdapter', () => {
  it('is per-user only for external-oauth', () => {
    expect(perUserHistoryFor('external-oauth')).toBe(true)
    for (const m of ['pat', 'keypair-service', 'local-pat']) expect(perUserHistoryFor(m)).toBe(false)
  })
  it("follows Jira's color mode", () => {
    expect(colorModeTheme()).toBe('default')
    document.documentElement.dataset.colorMode = 'dark'
    expect(colorModeTheme()).toBe('dark')
  })
  it('has no preamble with no context and no allowed actions', () => {
    expect(jiraShellAdapter.buildContextPreamble?.()).toBeUndefined()
  })
})
