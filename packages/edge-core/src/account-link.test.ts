// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest'
import {
  ACCESS_REUSE_MARGIN_S,
  LINK_TTL_S,
  PermanentRefreshError,
  TransientRefreshError,
  createAccountLink,
  createOAuthStateCodec,
  createPkcePair,
  randomToken,
  type KvLike,
} from './account-link'

const SECRET = 'x'.repeat(32)
const OTHER = 'y'.repeat(32)
const ID = { t: 'T1', u: 'U1' }
const link = createAccountLink({ issuer: 'agents-embed-test-link', salt: 'agents-embed-test-link' })

function memKv(): KvLike & { map: Map<string, string>; ttls: Map<string, number | undefined> } {
  const map = new Map<string, string>()
  const ttls = new Map<string, number | undefined>()
  return {
    map,
    ttls,
    async get(k) { return map.get(k) ?? null },
    async put(k, v, o) { map.set(k, v); ttls.set(k, o?.expirationTtl) },
    async delete(k) { map.delete(k) },
  }
}

describe('link codes', () => {
  it('round-trips identity and a jti', async () => {
    const code = await link.mintLinkCode(ID, SECRET)
    const opened = await link.openLinkCode(code, SECRET)
    expect(opened).toMatchObject(ID)
    expect(opened?.jti).toMatch(/[0-9a-f-]{36}/)
  })

  it('does not open with another secret, another host or as a record', async () => {
    const code = await link.mintLinkCode(ID, SECRET)
    expect(await link.openLinkCode(code, OTHER)).toBeNull()
    const other = createAccountLink({ issuer: 'agents-embed-test-link', salt: 'other-salt' })
    expect(await other.openLinkCode(code, SECRET)).toBeNull()
    expect(await link.openLink(code, ID, SECRET)).toBeNull()
    expect(await link.openLinkCode('garbage', SECRET)).toBeNull()
  })

  it('consumes a jti once, including concurrent attempts', async () => {
    const kv = memKv()
    const [a, b] = await Promise.all([link.consumeJti(kv, 'j1'), link.consumeJti(kv, 'j1')])
    expect([a, b].filter(Boolean)).toHaveLength(1)
    expect(await link.consumeJti(kv, 'j1')).toBe(false)
    expect(kv.map.has('jti:j1')).toBe(true)
  })

  it('uses an atomic putIfAbsent when the store has one', async () => {
    const kv = memKv()
    const calls: [string, number | undefined][] = []
    const atomic = {
      ...kv,
      putIfAbsent: async (k: string, v: string, o?: { expirationTtl?: number }) => {
        calls.push([k, o?.expirationTtl])
        if (kv.map.has(k)) return false
        kv.map.set(k, v)
        return true
      },
    }
    expect(await link.consumeJti(atomic, 'j2')).toBe(true)
    expect(await link.consumeJti(atomic, 'j2')).toBe(false)
    expect(calls[0]).toEqual(['jti:j2', 660])
  })

  it('rejects a short secret', async () => {
    await expect(link.mintLinkCode(ID, 'short')).rejects.toThrow('BOT_LINK_SECRET must be at least 32 bytes')
    const named = createAccountLink({ issuer: 'i', salt: 's', secretName: 'MY_SECRET' })
    await expect(named.mintLinkCode(ID, 'short')).rejects.toThrow('MY_SECRET')
  })
})

describe('stored links', () => {
  const record = { rt: 'rt0', at: 'at0', atExp: 2_000_000_000 }

  it('seals bound to the identity', async () => {
    const sealed = await link.sealLink(record, ID, SECRET)
    expect(await link.openLink(sealed, ID, SECRET)).toEqual(record)
    expect(await link.openLink(sealed, { t: 'T1', u: 'U2' }, SECRET)).toBeNull()
    expect(await link.openLink(sealed, ID, OTHER)).toBeNull()
  })

  it('saves under the host prefix with a 90-day TTL, and unlinks', async () => {
    const kv = memKv()
    const custom = createAccountLink({ issuer: 'i', salt: 's', keyPrefix: 'acct' })
    await custom.saveLink(kv, ID, record, SECRET)
    expect(kv.ttls.get('acct:T1:U1')).toBe(LINK_TTL_S)
    expect(await custom.hasLink(kv, ID, SECRET)).toBe(true)
    expect(await custom.hasLink(kv, ID, OTHER)).toBe(false)
    await custom.unlink(kv, ID)
    expect(await custom.hasLink(kv, ID, SECRET)).toBe(false)
  })
})

describe('getLinkedToken', () => {
  const now = 1_000_000

  it('returns unlinked when nothing is stored', async () => {
    expect(await link.getLinkedToken(memKv(), ID, SECRET, vi.fn(), now)).toEqual({ linked: false, reason: 'missing' })
  })

  it('deletes an unreadable record', async () => {
    const kv = memKv()
    await kv.put(link.linkKey(ID), 'junk')
    expect(await link.getLinkedToken(kv, ID, SECRET, vi.fn(), now)).toEqual({ linked: false, reason: 'unreadable' })
    expect(kv.map.size).toBe(0)
  })

  it('reuses the cached token outside the margin', async () => {
    const kv = memKv()
    await link.saveLink(kv, ID, { rt: 'rt', at: 'cached', atExp: now + ACCESS_REUSE_MARGIN_S + 1 }, SECRET)
    const refresh = vi.fn()
    expect(await link.getLinkedToken(kv, ID, SECRET, refresh, now)).toEqual({ linked: true, token: 'cached' })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refreshes inside the margin and stores the rotated refresh token', async () => {
    const kv = memKv()
    await link.saveLink(kv, ID, { rt: 'rt1', at: 'old', atExp: now + ACCESS_REUSE_MARGIN_S }, SECRET)
    const refresh = vi.fn().mockResolvedValue({ accessToken: 'new', expiresIn: 600, refreshToken: 'rt2' })
    expect(await link.getLinkedToken(kv, ID, SECRET, refresh, now)).toEqual({ linked: true, token: 'new' })
    expect(refresh).toHaveBeenCalledWith('rt1')
    const stored = await link.openLink(kv.map.get(link.linkKey(ID))!, ID, SECRET)
    expect(stored).toEqual({ rt: 'rt2', at: 'new', atExp: now + 600 })
  })

  it('keeps the old refresh token when none is rotated', async () => {
    const kv = memKv()
    await link.saveLink(kv, ID, { rt: 'rt1', at: 'old', atExp: 0 }, SECRET)
    await link.getLinkedToken(kv, ID, SECRET, async () => ({ accessToken: 'new', expiresIn: 60 }), now)
    expect((await link.openLink(kv.map.get(link.linkKey(ID))!, ID, SECRET))?.rt).toBe('rt1')
  })

  it('unlinks on a permanent failure', async () => {
    const kv = memKv()
    await link.saveLink(kv, ID, { rt: 'rt1', at: 'old', atExp: 0 }, SECRET)
    const refresh = vi.fn().mockRejectedValue(new PermanentRefreshError('token endpoint returned 400 invalid_grant'))
    expect(await link.getLinkedToken(kv, ID, SECRET, refresh, now)).toEqual({
      linked: false,
      reason: 'refused',
      detail: 'token endpoint returned 400 invalid_grant',
    })
    expect(kv.map.has(link.linkKey(ID))).toBe(false)
  })

  it('keeps the link and rethrows a transient failure', async () => {
    const kv = memKv()
    await link.saveLink(kv, ID, { rt: 'rt1', at: 'old', atExp: 0 }, SECRET)
    const refresh = vi.fn().mockRejectedValue(new TransientRefreshError())
    await expect(link.getLinkedToken(kv, ID, SECRET, refresh, now)).rejects.toBeInstanceOf(TransientRefreshError)
    expect(kv.map.has(link.linkKey(ID))).toBe(true)
  })
})

describe('oauth state and pkce', () => {
  const codec = createOAuthStateCodec<{ v: string; n: string }>(
    { issuer: 'agents-embed-test-state', salt: 'agents-embed-test-link' },
    (p) => (typeof p.v === 'string' && typeof p.n === 'string' ? { v: p.v, n: p.n } : null),
  )

  it('round-trips and rejects tampering, other secrets and expiry', async () => {
    const sealed = await codec.seal({ v: 'verifier', n: 'nonce' }, SECRET)
    expect(await codec.open(sealed, SECRET)).toEqual({ v: 'verifier', n: 'nonce' })
    expect(await codec.open(sealed, OTHER)).toBeNull()
    expect(await codec.open(`${sealed}x`, SECRET)).toBeNull()
    vi.useFakeTimers()
    try {
      const short = await codec.seal({ v: 'a', n: 'b' }, SECRET, 1)
      vi.setSystemTime(Date.now() + 5_000)
      expect(await codec.open(short, SECRET)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not open a link code', async () => {
    const code = await link.mintLinkCode(ID, SECRET)
    expect(await codec.open(code, SECRET)).toBeNull()
  })

  it('makes an S256 pair', async () => {
    const { verifier, challenge } = await createPkcePair()
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
    expect(challenge).toBe(Buffer.from(digest).toString('base64url'))
    expect(randomToken(16)).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })
})
