// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appAccountId, isTriggered, leadingText, parseCommentEvent, resetEventCachesForTest, type CommentEvent } from './events'

beforeEach(() => resetEventCachesForTest())

const ev = (o: Partial<CommentEvent> = {}): CommentEvent => ({
  eventType: 'avi:jira:commented:issue', issueKey: 'A-1', commentId: '1', authorId: 'u', text: '/snowflake hi', mentioned: [], ...o,
})

describe('leadingText', () => {
  it('reads plain strings and ADF, capped', () => {
    expect(leadingText('abc', 2)).toBe('ab')
    expect(leadingText({ content: [{ content: [{ type: 'text', text: 'one ' }, { type: 'text', text: 'two' }] }] })).toBe('one two')
    expect(leadingText(null)).toBe('')
  })
})

describe('parseCommentEvent', () => {
  it('needs an event type, an issue key and a comment id (string or number)', () => {
    expect(parseCommentEvent('nope')).toBeNull()
    expect(parseCommentEvent(JSON.stringify({ eventType: 'e', issue: { key: 'A-1' } }))).toBeNull()
    expect(parseCommentEvent(JSON.stringify({ eventType: 'e', issue: { key: 'A-1' }, comment: { id: 7, body: 'x' }, mentionedAccountIds: ['a', 1] }))).toEqual({
      eventType: 'e', issueKey: 'A-1', commentId: '7', authorId: undefined, text: 'x', mentioned: ['a'],
    })
  })
})

describe('isTriggered', () => {
  it('matches the trigger case-insensitively after leading space, and mentions only of the app', () => {
    expect(isTriggered(ev({ text: '  /SNOWFLAKE hi' }), '/snowflake', 'app')).toBe(true)
    expect(isTriggered(ev({ text: 'hi /snowflake' }), '/snowflake', 'app')).toBe(false)
    expect(isTriggered(ev({ eventType: 'avi:jira:mentioned:comment', mentioned: ['app'] }), '/snowflake', 'app')).toBe(true)
    expect(isTriggered(ev({ eventType: 'avi:jira:mentioned:comment', mentioned: ['app'] }), '/snowflake', undefined)).toBe(false)
    expect(isTriggered(ev({ authorId: 'app' }), '/snowflake', 'app')).toBe(false)
  })
})

describe('appAccountId', () => {
  it('caches per installation and does not cache a failure', async () => {
    const fetchFn = vi.fn(async () => Response.json({ accountId: 'app', accountType: 'app' }))
    expect(await appAccountId(fetchFn, 'i', 'https://api.atlassian.com/ex/jira/c', 't')).toBe('app')
    expect(await appAccountId(fetchFn, 'i', 'https://api.atlassian.com/ex/jira/c', 't')).toBe('app')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const failing = vi.fn(async () => new Response(null, { status: 500 }))
    expect(await appAccountId(failing, 'j', 'https://api.atlassian.com/ex/jira/c', 't')).toBeUndefined()
    const throwing = vi.fn(async () => { throw new Error('down') })
    expect(await appAccountId(throwing, 'j', 'https://api.atlassian.com/ex/jira/c', 't')).toBeUndefined()
  })
})

describe('appAccountId (J-4)', () => {
  it('refuses, and does not cache, a token that is not the app\'s own', async () => {
    const user = vi.fn(async () => Response.json({ accountId: 'victim', accountType: 'atlassian' }))
    expect(await appAccountId(user, 'k', 'https://api.atlassian.com/ex/jira/c', 't')).toBe('not-app')
    expect(await appAccountId(user, 'k', 'https://api.atlassian.com/ex/jira/c', 't')).toBe('not-app')
    expect(user).toHaveBeenCalledTimes(2)
    const app = vi.fn(async () => Response.json({ accountId: 'app', accountType: 'app' }))
    expect(await appAccountId(app, 'k', 'https://api.atlassian.com/ex/jira/c', 't')).toBe('app')
  })
})
