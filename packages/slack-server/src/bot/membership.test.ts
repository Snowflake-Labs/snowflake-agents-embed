// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import { config, FakeSlack, PAT_ENV } from '../test/helpers.js'
import { classifyUser, createMembershipChecker, membershipAllowed, type Membership } from './membership.js'

const ALL: Membership[] = ['member', 'guest', 'external', 'unknown']

describe('classifyUser', () => {
  it('tells members, guests and external users apart, and fails closed', () => {
    expect(classifyUser({ team_id: 'T1' }, 'T1')).toBe('member')
    expect(classifyUser({ team_id: 'T2', enterprise_user: { enterprise_id: 'E1' } }, 'E1')).toBe('member')
    expect(classifyUser({ team_id: 'T1', is_restricted: true }, 'T1')).toBe('guest')
    expect(classifyUser({ team_id: 'T1', is_ultra_restricted: true }, 'T1')).toBe('guest')
    expect(classifyUser({ team_id: 'T2' }, 'T1')).toBe('external')
    expect(classifyUser({ team_id: 'T1', is_stranger: true }, 'T1')).toBe('external')
    expect(classifyUser(undefined, 'T1')).toBe('unknown')
    expect(classifyUser({}, 'T1')).toBe('unknown')
    expect(classifyUser({ team_id: 'T1', deleted: true }, 'T1')).toBe('unknown')
  })

  it('allows guests and external users only on the admin opt-ins', () => {
    expect(ALL.map((m) => membershipAllowed(m, config()))).toEqual([true, false, false, false])
    const on = config({ ...PAT_ENV, SLACK_ALLOW_GUESTS: '1', SLACK_ALLOW_EXTERNAL_USERS: '1' })
    expect(ALL.map((m) => membershipAllowed(m, on))).toEqual([true, true, true, false])
  })
})

describe('createMembershipChecker', () => {
  it('caches an answer per user for a while, never a failed lookup, and prefers SLACK_TEAM_ID', async () => {
    let t = 0
    const fake = new FakeSlack()
    const check = createMembershipChecker(config({ ...PAT_ENV, SLACK_TEAM_ID: 'T1' }), () => t)
    fake.results['users.info'] = { user: { team_id: 'T1', is_restricted: true } }
    expect(await check.check(fake, 'T1', 'U1')).toBe('guest')
    expect(await check.allowed(fake, 'T1', 'U1')).toBe(false)
    expect(fake.methods()).toEqual(['users.info'])
    t = 11 * 60_000
    fake.results['users.info'] = { user: { team_id: 'T1' } }
    expect(await check.allowed(fake, 'T1', 'U1')).toBe(true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.fail['users.info'] = 'ratelimited'
    expect(await check.check(fake, 'T1', 'U2')).toBe('unknown')
    delete fake.fail['users.info']
    expect(await check.check(fake, 'T1', 'U2')).toBe('member')
    warn.mockRestore()
  })
})
