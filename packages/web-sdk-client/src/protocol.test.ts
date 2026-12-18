// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import {
  MAX_CONTEXT_BYTES,
  NONCE,
  checkContext,
  isActionKind,
  isEnvelope,
  isSupportedVersion,
  nextId,
  normalizeAllowedActions,
  parseEdgeOrigin,
  randomNonce,
  reply,
  request,
} from './protocol.js'

describe('parseEdgeOrigin', () => {
  it.each([
    ['https://edge.example.com', 'https://edge.example.com'],
    ['https://edge.example.com/', 'https://edge.example.com'],
    ['https://edge.example.com:8443', 'https://edge.example.com:8443'],
    ['http://localhost:8787', 'http://localhost:8787'],
    ['http://127.0.0.1:8787/', 'http://127.0.0.1:8787'],
  ])('accepts %s', (input, want) => expect(parseEdgeOrigin(input)).toBe(want))

  it.each([
    'http://edge.example.com',
    'https://edge.example.com/embed/',
    'https://edge.example.com/?x=1',
    'https://edge.example.com/#x',
    'https://u:p@edge.example.com',
    'javascript:alert(1)',
    'not a url',
  ])('rejects %s', (input) => expect(parseEdgeOrigin(input)).toBeNull())
})

describe('action kinds', () => {
  it('accepts built-ins and well-formed custom kinds', () => {
    expect(isActionKind('navigate')).toBe(true)
    expect(isActionKind('setFilter')).toBe(true)
    expect(isActionKind('custom:open-order')).toBe(true)
    expect(isActionKind('custom:Open')).toBe(false)
    expect(isActionKind('custom:')).toBe(false)
    expect(isActionKind(`custom:a${'b'.repeat(32)}`)).toBe(false)
    expect(isActionKind('eval')).toBe(false)
    expect(isActionKind(3)).toBe(false)
  })

  it('normalizes the allowed list', () => {
    expect(normalizeAllowedActions(['setFilter', 'bogus', 'setFilter', 'custom:x'])).toEqual(['setFilter', 'custom:x'])
    expect(normalizeAllowedActions('setFilter')).toEqual([])
  })
})

describe('checkContext', () => {
  it('copies plain JSON and strips control characters', () => {
    const r = checkContext({ region: 'West\u0000', n: 2, nested: { list: [1, 'a\u0007'] }, nil: null })
    expect(r).toEqual({ ok: true, value: { region: 'West', n: 2, nested: { list: [1, 'a'] }, nil: null } })
  })

  it.each([
    [[], 'plain object'],
    [new Date(), 'plain object'],
    [{ a: Number.NaN }, 'finite'],
    [{ a: { b: { c: { d: { e: 1 } } } } }, 'deeper'],
    [Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i])), 'more than'],
    [{ f: () => 1 }, 'JSON'],
    [{ big: 'x'.repeat(MAX_CONTEXT_BYTES) }, 'larger'],
  ])('rejects %#', (input, msg) => {
    const r = checkContext(input)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain(msg)
  })
})

describe('envelopes', () => {
  it('builds and recognizes requests and replies', () => {
    const req = request('1', 'hello', { nonce: 'n' })
    expect(isEnvelope(req)).toBe(true)
    expect(req).toMatchObject({ src: 'snowflake-agents', v: 1, type: 'hello', data: { nonce: 'n' } })
    expect(request('2', 'newThread')).not.toHaveProperty('data')
    expect(reply('1', false, { error: 'no' })).toMatchObject({ ok: false, error: 'no' })
  })

  it('rejects foreign or malformed messages', () => {
    expect(isEnvelope(null)).toBe(false)
    expect(isEnvelope({ src: 'other', v: 1, id: '1' })).toBe(false)
    expect(isEnvelope({ src: 'snowflake-agents', v: 1, id: '' })).toBe(false)
    expect(isEnvelope({ src: 'snowflake-agents', v: 1, id: 'x'.repeat(65) })).toBe(false)
    expect(isEnvelope({ src: 'snowflake-agents', v: '1', id: '1' })).toBe(false)
  })

  it('accepts minor versions of v1 only', () => {
    expect(isSupportedVersion(1)).toBe(true)
    expect(isSupportedVersion(1.4)).toBe(true)
    expect(isSupportedVersion(2)).toBe(false)
  })

  it('makes unique ids and 128-bit nonces', () => {
    expect(nextId()).not.toBe(nextId())
    expect(randomNonce()).toMatch(NONCE)
    expect(randomNonce()).not.toBe(randomNonce())
  })
})
