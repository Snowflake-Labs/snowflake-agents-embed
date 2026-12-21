// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { DurableInstallationStore, EnvInstallationStore } from './installation.js'
import { MemoryKv } from './memory.js'
import { createStateStore } from './store.js'

describe('MemoryKv', () => {
  it('sets, deletes and evicts the oldest key', async () => {
    const kv = new MemoryKv(2)
    await kv.set('a', '1')
    await kv.set('b', '2')
    await kv.set('a', '3')
    await kv.set('c', '4')
    expect(await kv.get('b')).toBeUndefined()
    expect(await kv.get('a')).toBe('3')
    await kv.set('a', undefined)
    expect(kv.size).toBe(1)
  })

  it('claims once until the claim expires', async () => {
    let t = 0
    const kv = new MemoryKv(10, () => t)
    expect(await kv.claim('e', 60)).toBe(true)
    expect(await kv.claim('e', 60)).toBe(false)
    t = 60_001
    expect(await kv.get('e')).toBeUndefined()
    expect(await kv.claim('e', 60)).toBe(true)
    await kv.set('d', 'v')
    t = 10 ** 9
    expect(await kv.get('d')).toBe('v')
  })
})

describe('createStateStore', () => {
  it('caches agent choices for a minute', async () => {
    const kv = new MemoryKv()
    let t = 0
    const s = createStateStore(kv, () => t)
    await s.setUserAgent('T', 'U', 'A.B.C')
    await kv.set('agent:user:T:U', 'X.Y.Z')
    expect(await s.getUserAgent('T', 'U')).toBe('A.B.C')
    t = 61_000
    expect(await s.getUserAgent('T', 'U')).toBe('X.Y.Z')
    await s.setChannelAgent('T', 'C', 'D.E.F')
    expect(await s.getChannelAgent('T', 'C')).toBe('D.E.F')
    await s.setChannelAgent('T', 'C', undefined)
    expect(await s.getChannelAgent('T', 'C')).toBeUndefined()
  })

  it('round-trips thread links and drops malformed ones', async () => {
    const kv = new MemoryKv()
    const s = createStateStore(kv)
    await s.setThread('T', 'C', '1.2', { threadId: 5, parentMessageId: 9, agentFqn: 'A.B.C' })
    expect(await s.getThread('T', 'C', '1.2')).toEqual({ threadId: 5, parentMessageId: 9, agentFqn: 'A.B.C' })
    await kv.set('thread:T:C:x', JSON.stringify({ threadId: 1, parentMessageId: 2, agentFqn: 3 }))
    expect(await s.getThread('T', 'C', 'x')).toEqual({ threadId: 1, parentMessageId: 2 })
    await kv.set('thread:T:C:y', JSON.stringify({ threadId: 'a', parentMessageId: 2 }))
    expect(await s.getThread('T', 'C', 'y')).toBeUndefined()
    await kv.set('thread:T:C:z', '{')
    expect(await s.getThread('T', 'C', 'z')).toBeUndefined()
    expect(await s.getThread('T', 'C', 'none')).toBeUndefined()
  })

  it('namespaces claims', async () => {
    const kv = new MemoryKv()
    const s = createStateStore(kv)
    expect(await s.claim('event:E1', 60)).toBe(true)
    expect(await s.claim('event:E1', 60)).toBe(false)
    expect(await kv.claim('event:E1', 60)).toBe(true)
  })

  it('bounds the agent cache', async () => {
    const s = createStateStore(new MemoryKv())
    for (let i = 0; i < 5002; i++) await s.getUserAgent('T', `U${i}`)
    expect(await s.getUserAgent('T', 'U0')).toBeUndefined()
  })
})

describe('EnvInstallationStore', () => {
  it('filters by team and revokes in-process', async () => {
    const s = new EnvInstallationStore({ teamId: 'T1', botToken: 'xoxb' })
    expect(await s.get('T1')).toMatchObject({ botToken: 'xoxb' })
    expect(await s.get('T2')).toBeUndefined()
    expect(await s.get(undefined)).toBeDefined()
    s.setBotUserId('UB')
    expect((await s.get('T1'))!.botUserId).toBe('UB')
    await s.revoke('T2')
    expect(await s.get('T1')).toBeDefined()
    await s.revoke('T1')
    expect(await s.get('T1')).toBeUndefined()
    const any = new EnvInstallationStore({ botToken: 'x' })
    await any.revoke('T9')
    expect(await any.get('T9')).toBeUndefined()
  })
})

describe('DurableInstallationStore', () => {
  it('shares a revocation through the store and clears it for a new token', async () => {
    const kv = new MemoryKv()
    const a = new DurableInstallationStore({ teamId: 'T1', botToken: 'xoxb-1' }, kv, () => 0)
    const b = new DurableInstallationStore({ teamId: 'T1', botToken: 'xoxb-1' }, kv)
    expect(await b.active('T1')).toBe(true)
    await a.revoke('T2')
    expect(await b.active('T1')).toBe(true)
    await a.revoke('T1')
    expect(await a.active('T1')).toBe(false)
    expect(await b.active('T1')).toBe(false)
    expect(JSON.parse((await kv.get('install:T1'))!)).toMatchObject({ revokedAt: '1970-01-01T00:00:00.000Z' })
    expect(JSON.stringify(await kv.get('install:T1'))).not.toContain('xoxb')
    const rotated = new DurableInstallationStore({ teamId: 'T1', botToken: 'xoxb-2' }, kv)
    expect(await rotated.active('T1')).toBe(true)
    await kv.set('install:T1', '{')
    expect(await b.active('T1')).toBe(true)
    expect(await b.active('T2')).toBe(false)
  })
})
