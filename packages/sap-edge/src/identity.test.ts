// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { parseUserMap, resolveLogin, userKey } from './identity'

const who = { sid: 'S4H', client: '100', sub: 'ALICE', email: 'alice@example.com' }

describe('parseUserMap', () => {
  it('treats an empty value as an empty map and malformed JSON as a config error', () => {
    expect(parseUserMap(undefined)?.size).toBe(0)
    for (const raw of ['nope', '[]', '{"a":1}', '{"a":" "}']) expect(parseUserMap(raw)).toBeNull()
  })
  it('upper-cases keys, since SAP user names are case-insensitive', () => {
    expect(parseUserMap('{"s4h/100/alice":" ALICE_SF "}')?.get('S4H/100/ALICE')).toBe('ALICE_SF')
  })
})

describe('resolveLogin', () => {
  const map = new Map([['S4H/100/ALICE', 'ALICE_SF']])
  it('prefers the map', () => {
    expect(resolveLogin(who, map, true)).toEqual({ ok: true, login: 'ALICE_SF', key: 'S4H/100/ALICE' })
  })
  it('falls back to the email only when enabled', () => {
    expect(resolveLogin(who, new Map(), true)).toMatchObject({ ok: true, login: 'alice@example.com' })
    expect(resolveLogin(who, new Map(), false)).toEqual({ ok: false, reason: 'unmapped', key: 'S4H/100/ALICE' })
  })
  it('fails closed on a missing or malformed email', () => {
    for (const email of [null, 'not-an-email', 'a b@example.com']) {
      expect(resolveLogin({ ...who, email }, new Map(), true).ok).toBe(false)
    }
  })
  it('does not mix up clients or systems', () => {
    expect(resolveLogin({ ...who, client: '200' }, map, false).ok).toBe(false)
    expect(userKey('s4h', '100', 'alice')).toBe('S4H/100/ALICE')
  })
})
