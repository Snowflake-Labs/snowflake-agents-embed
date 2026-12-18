import { describe, expect, it } from 'vitest'
import { isCompletionCode, isCompletionScriptRequest } from './oauth-completion'

describe('isCompletionScriptRequest', () => {
  it('matches only a read of the completion script', () => {
    expect(isCompletionScriptRequest('GET', '/oauth/complete.js')).toBe(true)
    expect(isCompletionScriptRequest('HEAD', '/oauth/complete.js')).toBe(true)
    expect(isCompletionScriptRequest('POST', '/oauth/complete.js')).toBe(false)
    expect(isCompletionScriptRequest('GET', '/oauth/poll')).toBe(false)
  })
})

describe('isCompletionCode', () => {
  it('accepts an absent code or a base64url code of 32-128 chars', () => {
    expect(isCompletionCode(undefined)).toBe(true)
    expect(isCompletionCode('A'.repeat(43))).toBe(true)
    expect(isCompletionCode('a_b-'.repeat(8))).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isCompletionCode(null)).toBe(false)
    expect(isCompletionCode(42)).toBe(false)
    expect(isCompletionCode('')).toBe(false)
    expect(isCompletionCode('short')).toBe(false)
    expect(isCompletionCode('A'.repeat(129))).toBe(false)
    expect(isCompletionCode(`${'A'.repeat(40)}"}`)).toBe(false)
  })
})
