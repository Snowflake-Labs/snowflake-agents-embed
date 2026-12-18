// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { decodeSnapshot, signSnapshotParam, snapshotFromUrl } from './share.js'

const secret = 'share-secret'
const EDGE = 'https://edge.example.com'
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

function link(o: unknown, sig?: string, origin = EDGE) {
  const s = enc(o)
  return `${origin}/share?s=${s}&sig=${sig ?? signSnapshotParam(s, secret)}`
}

describe('decodeSnapshot', () => {
  it('decodes a signed snapshot', () => {
    const s = enc({ t: 'Title', q: 'Q?', a: 'A.', id: 7 })
    expect(decodeSnapshot(s, signSnapshotParam(s, secret), secret)).toEqual({ title: 'Title', question: 'Q?', answer: 'A.', threadId: 7 })
  })

  it('fails closed without a valid HMAC, and ignores wrong types', () => {
    const s = enc({ q: 'Q' })
    expect(decodeSnapshot(s, 'bad', secret)).toEqual({})
    expect(decodeSnapshot(s, null, secret)).toEqual({})
    expect(decodeSnapshot(s, signSnapshotParam(s, secret))).toEqual({})
    const t = enc({ t: 1, q: 2, a: 3, id: 'x' })
    expect(decodeSnapshot(t, signSnapshotParam(t, secret), secret)).toEqual({})
    const junk = 'not-json'
    expect(decodeSnapshot(junk, signSnapshotParam(junk, secret), secret)).toEqual({})
  })
})

describe('snapshotFromUrl', () => {
  it('only reads edge share links with content', () => {
    expect(snapshotFromUrl(link({ q: 'Q' }), EDGE, secret)).toEqual({ question: 'Q' })
    expect(snapshotFromUrl(link({ q: 'Q' }), undefined, secret)).toBeUndefined()
    expect(snapshotFromUrl(link({ q: 'Q' }), EDGE, undefined)).toBeUndefined()
    expect(snapshotFromUrl(link({ q: 'Q' }, undefined, 'https://other.example.com'), EDGE, secret)).toBeUndefined()
    expect(snapshotFromUrl(`${EDGE}/?thread=1`, EDGE, secret)).toBeUndefined()
    expect(snapshotFromUrl(link({ id: 1 }), EDGE, secret)).toBeUndefined()
    expect(snapshotFromUrl('::', EDGE, secret)).toBeUndefined()
  })
})
