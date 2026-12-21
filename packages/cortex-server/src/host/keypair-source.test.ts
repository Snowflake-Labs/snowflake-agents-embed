// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { keypairCredentialSource } from './keypair-source.js'

function keypair() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return { user: 'SVC', privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
}

describe('keypairCredentialSource', () => {
  it('signs a key-pair JWT and reuses it for half its life', async () => {
    let t = 0
    const src = keypairCredentialSource({ account: 'myorg-myacct', keypair: keypair(), now: () => t })
    const a = await src()
    expect(a.tokenType).toBe('KEYPAIR_JWT')
    t = 10 * 60_000
    expect((await src()).token).toBe(a.token)
    t = 31 * 60_000
    const b = await src()
    expect(b.tokenType).toBe('KEYPAIR_JWT')
  })

  it('fails without key material', async () => {
    await expect(keypairCredentialSource({ account: 'a' })()).rejects.toThrow(/keypair-service/)
  })
})
