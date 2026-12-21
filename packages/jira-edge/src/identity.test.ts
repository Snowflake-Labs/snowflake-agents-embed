// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { parseUserMap, resolveLogin } from './identity'

const BASE = 'https://api.atlassian.com/ex/jira/cloud/'

describe('parseUserMap', () => {
  it('parses an object of non-empty logins and treats blank as empty', () => {
    expect(parseUserMap(' ')).toEqual(new Map())
    expect(parseUserMap('{"a":" ADA "}')).toEqual(new Map([['a', 'ADA']]))
  })
  it.each(['not json', '[]', 'null', '{"a":1}', '{"a":" "}'])('refuses %j', (raw) => {
    expect(parseUserMap(raw)).toBeNull()
  })
})

describe('resolveLogin', () => {
  it('trims the API base and reports a network failure as unavailable', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('down')
    })
    expect(await resolveLogin('a', BASE, 'tok', new Map(), fetchFn)).toEqual({ ok: false, reason: 'unavailable' })
    expect(fetchFn.mock.calls[0][0]).toBe('https://api.atlassian.com/ex/jira/cloud/rest/api/3/myself')
  })
  it('refuses a malformed email and a non-JSON body', async () => {
    const reply = (body: string) => vi.fn(async () => new Response(body, { status: 200 }))
    expect(await resolveLogin('a', BASE, 'tok', new Map(), reply('{"accountId":"a","emailAddress":"not-an-email"}'))).toEqual({ ok: false, reason: 'email-hidden' })
    expect(await resolveLogin('a', BASE, 'tok', new Map(), reply('<html>'))).toEqual({ ok: false, reason: 'no-user-token' })
  })
  it('treats 429 as unavailable', async () => {
    expect(await resolveLogin('a', BASE, 'tok', new Map(), vi.fn(async () => new Response(null, { status: 429 })))).toEqual({ ok: false, reason: 'unavailable' })
  })
})
