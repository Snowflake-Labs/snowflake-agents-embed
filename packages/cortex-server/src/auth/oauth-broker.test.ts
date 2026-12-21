import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'
import {
  bindMatches,
  bindTicket,
  COMPLETION_TTL_MS,
  confirmSession,
  createTicket,
  dropSession,
  dropTicket,
  getSession,
  getTicket,
  handleKeyFor,
  hasPending,
  oauthBrokerSize,
  pendingFull,
  resetOAuthBroker,
  stageSession,
  updateSession,
} from './oauth-broker.js'

const tokens = (at = 'at') => ({ accessToken: at, refreshToken: 'rt', accessTokenExpiresAt: Date.now() + 60_000 })

/** What the routes do on a good callback plus a good poll: stage, then redeem the code. */
function completeFlow(ticket: string, session: ReturnType<typeof tokens>): void {
  const key = getTicket(ticket)!.handleKey
  dropTicket(ticket)
  const code = stageSession(key, session)
  expect(confirmSession(key, code)).toEqual(session)
}

describe('broker', () => {
  beforeEach(() => resetOAuthBroker())
  afterEach(() => {
    resetOAuthBroker()
    vi.useRealTimers()
  })

  it('mints an unguessable ticket and stores the verifier', () => {
    const key = handleKeyFor('secret-a')
    const ticket = createTicket(key, 'verifier-1')!
    expect(ticket.length).toBeGreaterThanOrEqual(16)
    expect(getTicket(ticket)?.verifier).toBe('verifier-1')
    expect(hasPending(key)).toBe(true)
  })

  it('refuses a second flow for a handle with a live flow or session', () => {
    const key = handleKeyFor('secret-a')
    const ticket = createTicket(key, 'v')!
    expect(createTicket(key, 'v2')).toBeNull()
    completeFlow(ticket, tokens())
    expect(createTicket(key, 'v3')).toBeNull()
  })

  it('stores sessions under the handle hash, never the raw secret', () => {
    const ticket = createTicket(handleKeyFor('secret-a'), 'v')!
    completeFlow(ticket, tokens('at-1'))
    expect(getSession(handleKeyFor('secret-a'))?.accessToken).toBe('at-1')
    expect(getSession('secret-a')).toBeUndefined()
    expect(getTicket(ticket)).toBeUndefined()
  })

  it('binds a ticket once and matches only the issued bind value', () => {
    const ticket = createTicket(handleKeyFor('secret-a'), 'v')!
    const bind = bindTicket(ticket)!
    expect(bindTicket(ticket)).toBeNull()
    const pending = getTicket(ticket)!
    expect(bindMatches(pending, bind)).toBe(true)
    expect(bindMatches(pending, 'other')).toBe(false)
    expect(bindMatches(pending, undefined)).toBe(false)
  })

  it('updateSession replaces tokens for an existing session and ignores unknown handles', () => {
    const key = handleKeyFor('secret-a')
    completeFlow(createTicket(key, 'v')!, tokens('old'))
    updateSession(key, tokens('new'))
    expect(getSession(key)?.accessToken).toBe('new')
    updateSession(handleKeyFor('nope'), tokens())
    expect(getSession(handleKeyFor('nope'))).toBeUndefined()
  })

  it('dropSession removes a session', () => {
    const key = handleKeyFor('secret-a')
    completeFlow(createTicket(key, 'v')!, tokens())
    dropSession(key)
    expect(getSession(key)).toBeUndefined()
  })

  it('sweeps expired pending flows', () => {
    vi.useFakeTimers()
    const ticket = createTicket(handleKeyFor('secret-a'), 'v')!
    vi.advanceTimersByTime(11 * 60 * 1000)
    expect(getTicket(ticket)).toBeUndefined()
  })

  it('caps pending flows without evicting live sessions', () => {
    const live = handleKeyFor('live')
    completeFlow(createTicket(live, 'v')!, tokens('live-at'))
    for (let i = 0; i < 600; i++) createTicket(handleKeyFor(`flood-${i}`), 'v')
    expect(getSession(live)?.accessToken).toBe('live-at')
    expect(oauthBrokerSize()).toBeLessThanOrEqual(512 + 1)
  })

  it('CC-6: a full pending table refuses new tickets instead of evicting in-flight sign-ins', () => {
    const first = createTicket(handleKeyFor('first'), 'v')!
    for (let i = 0; i < 600; i++) createTicket(handleKeyFor(`flood-${i}`), 'v')
    expect(pendingFull()).toBe(true)
    expect(getTicket(first)).toBeDefined()
    expect(createTicket(handleKeyFor('late'), 'v')).toBeNull()
  })

  it('a staged sign-in is not a session until its code is redeemed', () => {
    const key = handleKeyFor('secret-a')
    const code = stageSession(key, tokens('at-1'))
    expect(getSession(key)).toBeUndefined()
    expect(hasPending(key)).toBe(true)
    expect(createTicket(key, 'v')).toBeNull()
    expect(confirmSession(key, code)?.accessToken).toBe('at-1')
    expect(getSession(key)?.accessToken).toBe('at-1')
  })

  it('the completion code is single-use and a wrong code burns the staged sign-in', () => {
    const key = handleKeyFor('secret-a')
    const code = stageSession(key, tokens())
    expect(confirmSession(key, 'x'.repeat(43))).toBeUndefined()
    expect(confirmSession(key, code)).toBeUndefined()
    expect(getSession(key)).toBeUndefined()
    expect(hasPending(key)).toBe(false)

    const key2 = handleKeyFor('secret-b')
    const code2 = stageSession(key2, tokens())
    expect(confirmSession(key2, code2)).toBeDefined()
    dropSession(key2)
    expect(confirmSession(key2, code2)).toBeUndefined()
  })

  it('the completion code expires after COMPLETION_TTL_MS', () => {
    vi.useFakeTimers()
    const key = handleKeyFor('secret-a')
    const code = stageSession(key, tokens())
    vi.advanceTimersByTime(COMPLETION_TTL_MS + 1)
    expect(hasPending(key)).toBe(false)
    expect(confirmSession(key, code)).toBeUndefined()
    expect(getSession(key)).toBeUndefined()
  })
})
