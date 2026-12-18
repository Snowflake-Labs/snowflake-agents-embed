// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { BridgeRejection } from '@snowflake-agents/web-sdk/protocol'
import { fakeBridge } from '../test/fakeBridge.js'
import { setBridge } from './bridge.js'
import { resetEmbedState, setEmbedState } from './state.js'
import { SignInError, classifySignInError, mintSession, refreshWindow, useWebSdkAuth } from './useWebSdkAuth.js'

const PO = 'https://portal.example'

function stubFetch(routes: Record<string, () => Response>) {
  const fn = vi.fn(async (url: string) => (routes[String(url)] ?? (() => Response.json({})))())
  vi.stubGlobal('fetch', fn)
  return fn
}

function bodyOf(fn: ReturnType<typeof stubFetch>, path: string) {
  const call = fn.mock.calls.find((c) => c[0] === path)!
  return { body: JSON.parse((call[1] as RequestInit).body as string), init: call[1] as RequestInit }
}

afterEach(() => {
  setBridge(null)
  resetEmbedState()
  vi.unstubAllGlobals()
})

describe('mintSession', () => {
  it('embedder-jwt asks the page for a token and posts it with the parent origin', async () => {
    setEmbedState({ mode: 'embedder-jwt', parentOrigin: PO, hasTokenProvider: true })
    fakeBridge({ getToken: () => ({ token: 'jwt-1', expiresIn: 300 }) })
    const f = stubFetch({ '/session/jwt': () => Response.json({ session: 's1', expiresIn: 900 }) })
    const r = await mintSession()
    expect(r).toEqual({ token: 's1', expiresIn: refreshWindow(300) })
    const { body, init } = bodyOf(f, '/session/jwt')
    expect(body).toEqual({ token: 'jwt-1', parentOrigin: PO })
    expect(init.credentials).toBe('omit')
  })

  it('oidc accepts a bare string token and posts to /session/oidc', async () => {
    setEmbedState({ mode: 'oidc', parentOrigin: PO, hasTokenProvider: true })
    fakeBridge({ getToken: () => 'idp-token' })
    const f = stubFetch({ '/session/oidc': () => Response.json({ session: 's2', expiresIn: 600 }) })
    expect((await mintSession()).token).toBe('s2')
    expect(bodyOf(f, '/session/oidc').body.token).toBe('idp-token')
  })

  it('service modes post only the parent origin', async () => {
    setEmbedState({ mode: 'pat', parentOrigin: PO })
    const f = stubFetch({ '/session/service': () => Response.json({ session: 's3', expiresIn: 3600 }) })
    expect(await mintSession()).toEqual({ token: 's3', expiresIn: 3600 })
    expect(bodyOf(f, '/session/service').body).toEqual({ parentOrigin: PO })
  })

  it('fails clearly when a token mode has no getToken', async () => {
    setEmbedState({ mode: 'embedder-jwt', parentOrigin: PO, hasTokenProvider: false })
    await expect(mintSession()).rejects.toMatchObject({ kind: 'no-provider' })
  })

  it('maps a page rejection, a timeout and an empty token', async () => {
    setEmbedState({ mode: 'embedder-jwt', parentOrigin: PO, hasTokenProvider: true })
    fakeBridge({ getToken: () => { throw new BridgeRejection('nope') } })
    await expect(mintSession()).rejects.toMatchObject({ kind: 'provider' })
    fakeBridge({ getToken: () => { throw new Error('The embedding page did not respond.') } })
    await expect(mintSession()).rejects.toMatchObject({ kind: 'bridge-timeout' })
    fakeBridge({ getToken: () => ({ token: '' }) })
    await expect(mintSession()).rejects.toMatchObject({ kind: 'provider' })
  })

  it.each([[403, 'origin'], [401, 'token'], [409, 'mode'], [503, 'server'], [400, 'http']])('maps HTTP %i to %s', async (status, kind) => {
    setEmbedState({ mode: 'keypair-service', parentOrigin: PO })
    stubFetch({ '/session/service': () => new Response('x', { status }) })
    await expect(mintSession()).rejects.toMatchObject({ kind, status })
  })
})

describe('classifySignInError', () => {
  it('names the fix and the status', () => {
    expect(classifySignInError(new SignInError('origin', 'origin', 403))).toMatch(/HTTP 403.*ALLOWED_EMBED_ORIGINS/)
    expect(classifySignInError(new SignInError('no-provider', 'x'))).toMatch(/getToken/)
    expect(classifySignInError(new SignInError('provider', 'expired.'))).toMatch(/expired\.$/)
    expect(classifySignInError(new SignInError('bridge-timeout', 'x'))).toMatch(/did not answer/)
    expect(classifySignInError(new SignInError('token', 'x', 401))).toMatch(/HTTP 401/)
    expect(classifySignInError(new SignInError('mode', 'x', 409))).toMatch(/WEB_SDK_AUTH_MODE/)
    expect(classifySignInError(new SignInError('server', 'x', 503))).toMatch(/unavailable/)
    expect(classifySignInError(new SignInError('http', 'x', 400))).toMatch(/HTTP 400/)
    expect(classifySignInError(new Error('x'))).toMatch(/Could not connect/)
  })
})

describe('useWebSdkAuth', () => {
  it('becomes ready with the edge session', async () => {
    setEmbedState({ mode: 'pat', parentOrigin: PO })
    stubFetch({ '/session/service': () => Response.json({ session: 's9', expiresIn: 3600 }) })
    const { result } = renderHook(() => useWebSdkAuth())
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.token).toBe('s9')
  })

  it('tells the page about a terminal sign-in failure', async () => {
    setEmbedState({ mode: 'embedder-jwt', parentOrigin: PO, hasTokenProvider: true })
    const { notify } = fakeBridge({ getToken: () => 'jwt' })
    stubFetch({ '/session/jwt': () => new Response('x', { status: 403 }) })
    const { result } = renderHook(() => useWebSdkAuth())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'authError', status: 403 }))
  })
})
