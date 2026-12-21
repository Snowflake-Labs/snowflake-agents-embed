// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import { hasTenantRole, jwtPayload, parseTenants, scopes } from './tenants.js'

const jwt = (payload: unknown) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`

describe('parseTenants', () => {
  it('is undefined when unset', () => {
    expect(parseTenants(undefined)).toBeUndefined()
    expect(parseTenants('  ')).toBeUndefined()
  })
  it('parses role and agents, ignoring origins (edge-only)', () => {
    expect(parseTenants('{"a-1":{"role":"R","agents":["D.S.A"],"origins":["https://a.example"]}}')).toEqual({
      'a-1': { role: 'R', agents: [{ fqn: 'D.S.A', displayName: 'D.S.A' }] },
    })
  })
  it.each([
    ['not json', /must be JSON/],
    ['[]', /JSON object/],
    ['{}', /empty/],
    ['{"Acme":{"role":"R","agents":["D.S.A"]}}', /tenant "Acme"/],
    ['{"a":{"agents":["D.S.A"]}}', /a\.role/],
    ['{"a":{"role":"R; DROP","agents":["D.S.A"]}}', /a\.role/],
    ['{"a":{"role":"R","agents":[]}}', /a\.agents/],
    ['{"a":{"role":"R","agents":["D.S"]}}', /a\.agents/],
    ['{"a":null}', /a\.role/],
  ])('rejects %s', (raw, err) => {
    expect(() => parseTenants(raw)).toThrow(err)
  })
})

describe('jwtPayload', () => {
  it('decodes the payload segment', () => {
    expect(jwtPayload(jwt({ tenant: 'acme' }))).toEqual({ tenant: 'acme' })
  })
  it('is undefined for junk', () => {
    expect(jwtPayload('nodots')).toBeUndefined()
    expect(jwtPayload('a.!!!.c')).toBeUndefined()
    expect(jwtPayload(jwt([1]))).toBeUndefined()
  })
})

describe('scopes and hasTenantRole', () => {
  it('reads scp arrays, scp strings and scope strings', () => {
    expect(scopes({ scp: ['a', 1, 'b'] })).toEqual(['a', 'b'])
    expect(scopes({ scp: 'a  b' })).toEqual(['a', 'b'])
    expect(scopes({ scope: 'session:role:X' })).toEqual(['session:role:X'])
    expect(scopes({})).toEqual([])
  })
  it('matches the role case-insensitively', () => {
    expect(hasTenantRole({ scp: 'session:role:acme_r' }, 'ACME_R')).toBe(true)
    expect(hasTenantRole({ scp: 'session:role:OTHER' }, 'ACME_R')).toBe(false)
    expect(hasTenantRole({ scp: 'session:role-any' }, 'ACME_R')).toBe(false)
  })
})
