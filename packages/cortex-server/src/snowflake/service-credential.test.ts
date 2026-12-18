// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SPCS_TOKEN_PATH, serviceCredentialSource } from './service-credential.js'

const missing = async () => {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
}

describe('serviceCredentialSource', () => {
  it('reads the SPCS token from the default path, trimmed, as an OAuth credential', async () => {
    const readToken = vi.fn(async () => 'spcs-tok\n')
    const cred = await serviceCredentialSource({ readToken })()
    expect(readToken).toHaveBeenCalledWith(SPCS_TOKEN_PATH)
    expect(cred).toEqual({ token: 'spcs-tok', tokenType: 'OAUTH', spcs: true })
  })

  it('reads a real file at a custom path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'svc-cred-'))
    const path = join(dir, 'token')
    await writeFile(path, '  file-tok  ')
    expect((await serviceCredentialSource({ path })()).token === 'file-tok').toBe(true)
  })

  it('caches for a minute, then re-reads the rotated token', async () => {
    let t = 0
    let token = 'first'
    const readToken = vi.fn(async () => token)
    const get = serviceCredentialSource({ readToken, now: () => t })
    expect((await get()).token).toBe('first')
    token = 'second'
    t = 59_999
    expect((await get()).token).toBe('first')
    expect(readToken).toHaveBeenCalledTimes(1)
    t = 60_000
    expect((await get()).token).toBe('second')
    expect(readToken).toHaveBeenCalledTimes(2)
  })

  it('falls back to SNOWFLAKE_PAT outside SPCS or when the file is blank', async () => {
    const pat = { token: 'the-pat', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }
    expect(await serviceCredentialSource({ pat: 'the-pat', readToken: missing })()).toEqual(pat)
    expect(await serviceCredentialSource({ pat: 'the-pat', readToken: async () => '  \n' })()).toEqual(pat)
  })

  it('does not cache the PAT fallback, so a token file that appears later wins', async () => {
    let read: () => Promise<string> = missing
    const get = serviceCredentialSource({ pat: 'the-pat', readToken: () => read() })
    expect((await get()).tokenType).toBe('PROGRAMMATIC_ACCESS_TOKEN')
    read = async () => 'spcs-tok'
    expect((await get()).tokenType).toBe('OAUTH')
  })

  it('throws a value-free error with neither a token file nor a PAT', async () => {
    const err = await serviceCredentialSource({ readToken: missing })().catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('No service credential: no SPCS session token and SNOWFLAKE_PAT is unset')
  })
})
