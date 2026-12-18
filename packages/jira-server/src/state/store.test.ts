import { describe, expect, it } from 'vitest'
import { MemoryKv } from './memory.js'
import { createStateStore } from './store.js'

describe('state store', () => {
  it('keeps one thread per issue and person, ignores a corrupt link, and claims once', async () => {
    const kv = new MemoryKv()
    const s = createStateStore(kv)
    await s.setThread('i', 'A-1', 'u1', { threadId: 1, parentMessageId: 2, agentFqn: 'D.S.A' })
    expect(await s.getThread('i', 'A-1', 'u1')).toEqual({ threadId: 1, parentMessageId: 2, agentFqn: 'D.S.A' })
    expect(await s.getThread('i', 'A-1', 'u2')).toBeUndefined()
    await kv.set('thread:i:A-1:u3', '{"threadId":"x"}')
    await kv.set('thread:i:A-1:u4', 'not json')
    expect(await s.getThread('i', 'A-1', 'u3')).toBeUndefined()
    expect(await s.getThread('i', 'A-1', 'u4')).toBeUndefined()
    expect(await s.claim('k', 60)).toBe(true)
    expect(await s.claim('k', 60)).toBe(false)
  })
  it('memory KV expires claims and evicts the oldest key', async () => {
    let now = 0
    const kv = new MemoryKv(2, () => now)
    expect(await kv.claim('c', 1)).toBe(true)
    now = 2000
    expect(await kv.claim('c', 1)).toBe(true)
    await kv.set('a', '1')
    await kv.set('b', '2')
    expect(kv.size).toBe(2)
    expect(await kv.get('c')).toBeUndefined()
    await kv.set('a', undefined)
    expect(await kv.get('a')).toBeUndefined()
  })
})
