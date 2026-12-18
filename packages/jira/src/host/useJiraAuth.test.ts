import { beforeEach, describe, expect, it } from 'vitest'
import { classifySignInError, mintSession, refreshWindow, SignInError } from './useJiraAuth.js'
import { setForge } from './forge.js'
import { fakeForge } from '../test/fakeForge.js'

beforeEach(() => setForge(null))

describe('mintSession', () => {
  it('mints through invokeRemote and refreshes at 80% of the session life', async () => {
    const forge = fakeForge({ remote: { status: 200, body: { session: 'sealed', expiresIn: 570 } } })
    setForge(forge)
    expect(await mintSession()).toEqual({ token: 'sealed', expiresIn: refreshWindow(570) })
    expect(forge.invokeRemote).toHaveBeenCalledWith('/session/forge', undefined)
  })
  it('throws the status and the edge reason', async () => {
    setForge(fakeForge({ remote: { status: 403, body: { error: 'x', reason: 'email-hidden' } } }))
    await expect(mintSession()).rejects.toMatchObject({ status: 403, reason: 'email-hidden' })
    setForge(fakeForge({ remote: { status: 200, body: {} } }))
    await expect(mintSession()).rejects.toBeInstanceOf(SignInError)
  })
})

describe('classifySignInError', () => {
  it.each([
    [new SignInError(403, 'email-hidden'), 'email is hidden'],
    [new SignInError(401), 'did not confirm your sign-in (HTTP 401)'],
    [new SignInError(403), 'not allowed to use the agent (HTTP 403)'],
    [new SignInError(503), 'unavailable (HTTP 503)'],
    [new SignInError(409), 'customer portal is not enabled'],
    [new SignInError(418), 'Could not connect to the agent service. Try again in a moment. (HTTP 418)'],
    [new Error('boom'), 'Could not connect'],
  ])('%s', (err, copy) => expect(classifySignInError(err)).toContain(copy))
})
