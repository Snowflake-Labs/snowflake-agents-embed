// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { signSlackRequest, verifySlackSignature } from './verify.js'

const secret = 's3cret'
const now = 1_700_000_000

function check(body: string, h: Record<string, string>, over: { secret?: string; nowS?: number; rawBody?: string } = {}) {
  return verifySlackSignature({
    signingSecret: over.secret ?? secret,
    timestamp: h['X-Slack-Request-Timestamp'],
    signature: h['X-Slack-Signature'],
    rawBody: over.rawBody ?? body,
    nowS: over.nowS ?? now,
  })
}

describe('verifySlackSignature', () => {
  it('accepts a request signed with the secret', () => {
    const h = signSlackRequest(secret, 'a=b', now)
    expect(check('a=b', h)).toBe(true)
  })

  it('rejects a changed body, wrong secret or stale timestamp', () => {
    const h = signSlackRequest(secret, 'a=b', now)
    expect(check('a=b', h, { rawBody: 'a=c' })).toBe(false)
    expect(check('a=b', h, { secret: 'other' })).toBe(false)
    expect(check('a=b', h, { nowS: now + 301 })).toBe(false)
    expect(check('a=b', h, { nowS: now - 301 })).toBe(false)
    expect(check('a=b', h, { nowS: now + 300 })).toBe(true)
  })

  it('rejects missing or malformed headers', () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: undefined, signature: 'v0=x', rawBody: '' })).toBe(false)
    expect(verifySlackSignature({ signingSecret: secret, timestamp: '1', signature: undefined, rawBody: '' })).toBe(false)
    expect(verifySlackSignature({ signingSecret: secret, timestamp: '12a', signature: 'v0=x', rawBody: '' })).toBe(false)
  })

  it('defaults to the wall clock', () => {
    const h = signSlackRequest(secret, '{}')
    expect(verifySlackSignature({ signingSecret: secret, timestamp: h['X-Slack-Request-Timestamp'], signature: h['X-Slack-Signature'], rawBody: '{}' })).toBe(true)
  })
})
