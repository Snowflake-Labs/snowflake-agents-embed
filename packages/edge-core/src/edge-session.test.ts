// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { EncryptJWT, SignJWT } from 'jose'
import { createEdgeSessionCodec, edgeSessionTtlS } from './edge-session'

const SECRET = 'test-secret-test-secret-test-secret'

interface Claims { sub: string; tok: string }

const codec = createEdgeSessionCodec<Claims>({
  issuer: 'host-a',
  salt: 'host-a',
  encode: (c) => ({ sub: c.sub, tok: c.tok }),
  decode: (p) => (typeof p.tok === 'string' && p.tok ? { sub: String(p.sub ?? ''), tok: p.tok } : null),
})
const CLAIMS: Claims = { sub: 's', tok: 'sf-token-value' }

describe('edge session codec', () => {
  it('round-trips claims', async () => {
    const token = await codec.sign(CLAIMS, SECRET)
    expect(await codec.open(token, SECRET)).toEqual(CLAIMS)
  })

  it('does not expose the carried token to the holder', async () => {
    const token = await codec.sign(CLAIMS, SECRET)
    for (const part of token.split('.')) {
      expect(Buffer.from(part, 'base64url').toString('utf8')).not.toContain('sf-token-value')
    }
  })

  it('rejects a session encrypted with another secret', async () => {
    const token = await codec.sign(CLAIMS, 'other-secret-other-secret-other-secret')
    expect(await codec.open(token, SECRET)).toBeNull()
  })

  it('rejects garbage and empty tokens', async () => {
    expect(await codec.open('junk', SECRET)).toBeNull()
    expect(await codec.open('', SECRET)).toBeNull()
  })

  it('rejects an expired session', async () => {
    const token = await codec.sign(CLAIMS, SECRET, 1)
    await new Promise((r) => setTimeout(r, 2100))
    expect(await codec.open(token, SECRET)).toBeNull()
  })

  it('rejects a signed-only (unencrypted) token', async () => {
    const token = await new SignJWT({ tok: 'x' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('host-a')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET))
    expect(await codec.open(token, SECRET)).toBeNull()
  })

  it('rejects the wrong issuer', async () => {
    const k = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SECRET)))
    const token = await new EncryptJWT({ tok: 'x' })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuer('someone-else')
      .setExpirationTime('1h')
      .encrypt(k)
    expect(await codec.open(token, SECRET)).toBeNull()
  })

  it('returns null when decode rejects the payload', async () => {
    const token = await codec.sign({ sub: 's', tok: '' }, SECRET)
    expect(await codec.open(token, SECRET)).toBeNull()
  })

  it('a session from a host with another salt does not open, even with the same issuer and secret', async () => {
    const other = createEdgeSessionCodec<Claims>({ issuer: 'host-a', salt: 'host-b', encode: (c) => ({ ...c }), decode: (p) => p as unknown as Claims })
    expect(await codec.open(await other.sign(CLAIMS, SECRET), SECRET)).toBeNull()
  })

  it('caps the lifetime at an hour and inside the token lifetime', () => {
    expect(edgeSessionTtlS(86_400)).toBe(3600)
    expect(edgeSessionTtlS(600)).toBe(570)
    expect(edgeSessionTtlS(5)).toBe(1)
  })
})

describe('edge session key handling', () => {
  it('refuses a secret shorter than 32 bytes', async () => {
    await expect(codec.sign(CLAIMS, 'short')).rejects.toThrow(/32 bytes/)
    expect(await codec.open('junk', 'short')).toBeNull()
  })
})
