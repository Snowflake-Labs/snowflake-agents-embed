// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serviceCredentialSource } from './service-credential.js'
import { kvTableDdl, SqlKv, type SqlFetch } from './sql-kv.js'

const OAUTH = async () => ({ token: 't', tokenType: 'OAUTH' as const })

describe('SqlKv', () => {
  afterEach(() => vi.restoreAllMocks())

  function sql(rows: string[][] | Response | (() => Response), now = () => 0) {
    const seen: { url: string; body: { statement: string; bindings: Record<string, { value: string }> } }[] = []
    const fetchImpl: SqlFetch = async (u, init) => {
      seen.push({ url: String(u), body: JSON.parse(String(init?.body)) })
      if (typeof rows === 'function') return rows()
      return rows instanceof Response ? rows : new Response(JSON.stringify({ data: rows }))
    }
    const kv = new SqlKv('myorg-myacct', 'DB.S.T', OAUTH, fetchImpl, {}, now)
    return { kv, seen }
  }

  it('binds keys and values and ignores expired rows on read', async () => {
    const r = sql([['v1']])
    expect(await r.kv.get('k')).toBe('v1')
    expect(r.seen[0]!.url).toContain('/api/v2/statements')
    expect(r.seen[0]!.body.statement).toBe('SELECT V FROM DB.S.T WHERE K = :1 AND (EXPIRES_AT IS NULL OR EXPIRES_AT > SYSDATE())')
    expect(r.seen[0]!.body.bindings['1']!.value).toBe('k')
    await r.kv.set('k', 'v2')
    expect(r.seen[1]!.body.statement).toMatch(/^MERGE INTO DB\.S\.T/)
    expect(r.seen[1]!.body.statement).toContain('EXPIRES_AT = NULL')
    expect(r.seen[1]!.body.bindings['2']!.value).toBe('v2')
    await r.kv.set('k', undefined)
    expect(r.seen[2]!.body.statement).toBe('DELETE FROM DB.S.T WHERE K = :1')
  })

  it('returns undefined with no rows and throws on HTTP errors', async () => {
    expect(await sql([]).kv.get('k')).toBeUndefined()
    const noData = new SqlKv('a', 'T', OAUTH, async () => new Response('{}'))
    expect(await noData.get('k')).toBeUndefined()
    await expect(sql(new Response('x', { status: 500 })).kv.get('k')).rejects.toThrow(/500/)
  })

  it('sends the SPCS token to SNOWFLAKE_HOST and a PAT to the account host', async () => {
    const urls: string[] = []
    const fetchImpl: SqlFetch = async (u) => {
      urls.push(String(u))
      return new Response('{}')
    }
    const env = { SNOWFLAKE_HOST: 'snowflake.us-west-2.aws.snowflakecomputing.com' }
    await new SqlKv('myorg-myacct', 'T', async () => ({ token: 't', tokenType: 'OAUTH', spcs: true }), fetchImpl, env).get('k')
    await new SqlKv('myorg-myacct', 'T', async () => ({ token: 'p', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' }), fetchImpl, env).get('k')
    expect(urls).toEqual([
      'https://snowflake.us-west-2.aws.snowflakecomputing.com/api/v2/statements',
      'https://myorg-myacct.snowflakecomputing.com/api/v2/statements',
    ])
    const noHost = new SqlKv('a', 'T', async () => ({ token: 't', tokenType: 'OAUTH', spcs: true }), fetchImpl, {})
    await expect(noHost.get('k')).rejects.toThrow(/SNOWFLAKE_HOST/)
  })

  it('claim wins only when the MERGE changed a row', async () => {
    let rows = [['1', '0']]
    const r = sql(() => new Response(JSON.stringify({ data: rows })), () => 1)
    expect(await r.kv.claim('event:E1', 3600)).toBe(true)
    // First claim also fires the background sweep.
    const merge = r.seen.find((s) => s.body.statement.startsWith('MERGE'))!
    expect(merge.body.statement).toContain('WHEN MATCHED AND t.EXPIRES_AT IS NOT NULL AND t.EXPIRES_AT <= SYSDATE()')
    expect(merge.body.statement).toContain('DATEADD(second, TO_NUMBER(:2), SYSDATE())')
    expect(merge.body.bindings).toEqual({ '1': { type: 'TEXT', value: 'event:E1' }, '2': { type: 'TEXT', value: '3600' } })
    rows = [['0', '1']]
    expect(await r.kv.claim('event:E1', 3600)).toBe(true)
    rows = [['0', '0']]
    expect(await r.kv.claim('event:E1', 3600)).toBe(false)
    rows = []
    expect(await r.kv.claim('event:E1', 3600)).toBe(false)
    await expect(r.kv.claim('k', 0)).rejects.toThrow(/positive integer/)
    await expect(r.kv.claim('k', 1.5)).rejects.toThrow(/positive integer/)
  })

  it('sweeps expired claims at most every ten minutes and swallows sweep errors', async () => {
    let t = 1
    const statements: string[] = []
    const fetchImpl: SqlFetch = async (_u, init) => {
      const { statement } = JSON.parse(String(init?.body)) as { statement: string }
      statements.push(statement)
      if (statement.startsWith('DELETE')) return new Response('x', { status: 500 })
      return new Response(JSON.stringify({ data: [['1', '0']] }))
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const kv = new SqlKv('a', 'T', OAUTH, fetchImpl, {}, () => t)
    await kv.claim('a', 60)
    await kv.claim('b', 60)
    t = 10 * 60_000 + 2
    await kv.claim('c', 60)
    await new Promise((r) => setTimeout(r, 0))
    const sweeps = statements.filter((s) => s === 'DELETE FROM T WHERE EXPIRES_AT IS NOT NULL AND EXPIRES_AT <= SYSDATE()')
    expect(sweeps).toHaveLength(2)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/sweep failed: .*500/))
  })

  it('kvTableDdl has the expiry column', () => {
    expect(kvTableDdl('DB.S.T')).toBe(
      'CREATE TABLE IF NOT EXISTS DB.S.T (K STRING NOT NULL PRIMARY KEY, V STRING NOT NULL, UPDATED_AT TIMESTAMP_NTZ, EXPIRES_AT TIMESTAMP_NTZ)',
    )
  })
})

describe('serviceCredentialSource', () => {
  it('reads the SPCS token, caches it a minute, then re-reads', async () => {
    let t = 0
    let token = 'a\n'
    const src = serviceCredentialSource({ readToken: async () => token, now: () => t })
    expect(await src()).toEqual({ token: 'a', tokenType: 'OAUTH', spcs: true })
    token = 'b'
    expect((await src()).token).toBe('a')
    t = 61_000
    expect((await src()).token).toBe('b')
  })

  it('falls back to the PAT, else throws', async () => {
    const missing = async () => {
      throw new Error('ENOENT')
    }
    expect(await serviceCredentialSource({ pat: 'p', readToken: missing })()).toEqual({ token: 'p', tokenType: 'PROGRAMMATIC_ACCESS_TOKEN' })
    expect(await serviceCredentialSource({ pat: 'p', readToken: async () => ' ' })()).toMatchObject({ token: 'p' })
    await expect(serviceCredentialSource({ readToken: missing })()).rejects.toThrow(/No service credential/)
    await expect(serviceCredentialSource({ path: '/nonexistent/token' })()).rejects.toThrow(/No service credential/)
  })
})
