// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { defaultRuntime } from '@snowflake-agents-embed/edge-core/runtime'
import { resetJwtCachesForTest } from './jwt'
import { resetOidcCacheForTest } from './oidc'
import { route } from './proxy'
import { openWebSdkSession } from './session'
import { baseEnv, browser, mintRequest, PARENT, SECRET } from './test-helpers'
import { AUDIENCE, ISSUER, makeKeys, signJwt, type TestKeys } from './test-keys'

// jose's Node build fetches a remote JWKS with node:https, not fetch, so the remote set is mocked.
const remote = vi.hoisted(() => ({ keys: [] as unknown[], down: false }))
vi.mock('jose', async (orig) => {
  const actual = await orig<typeof import('jose')>()
  return {
    ...actual,
    createRemoteJWKSet: () => (header: never, token: never) => {
      if (remote.down) throw new actual.errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response')
      return actual.createLocalJWKSet({ keys: remote.keys as never })(header, token)
    },
  }
})

let keys: TestKeys
let jwtEnv: Record<string, string>
beforeAll(async () => {
  keys = await makeKeys()
  jwtEnv = { ...baseEnv, WEB_SDK_JWT_ISSUER: ISSUER, WEB_SDK_JWT_AUDIENCE: AUDIENCE, WEB_SDK_JWT_PUBLIC_KEY: keys.publicPem }
})
afterEach(() => {
  resetJwtCachesForTest()
  resetOidcCacheForTest()
  vi.unstubAllGlobals()
})

const call = (req: Request, env: Record<string, string>) => route(req, env as never, defaultRuntime) as Promise<Response>
const mint = (path: string, token: unknown, env: Record<string, string>, parentOrigin = PARENT) =>
  call(mintRequest(path, { token, parentOrigin }), env)
const TENANTS = JSON.stringify({ acme: { role: 'ACME_R', agents: ['DB.S.A'], origins: [PARENT] } })
const acme = { tenant: 'acme', scp: 'session:role:ACME_R' }

describe('POST /session/jwt', () => {
  it('mints a session holding the verified token, capped to its life', async () => {
    const token = await signJwt(keys, { expInS: 600 })
    const res = await mint('/session/jwt', token, jwtEnv)
    expect(res.status).toBe(200)
    const { session, expiresIn } = (await res.json()) as { session: string; expiresIn: number }
    expect(expiresIn).toBeLessThanOrEqual(600)
    expect(await openWebSdkSession(session, SECRET)).toEqual({ m: 'jwt', tok: token, po: PARENT })
  })
  it('maps verification failures to 400/401/403/409/500', async () => {
    expect((await mint('/session/jwt', 'nope', jwtEnv)).status).toBe(401)
    expect((await mint('/session/jwt', await signJwt(keys, { aud: 'x' }), jwtEnv)).status).toBe(401)
    expect((await mint('/session/jwt', await signJwt(keys), jwtEnv, 'https://evil.example')).status).toBe(403)
    expect((await mint('/session/jwt', await signJwt(keys), { ...jwtEnv, WEB_SDK_AUTH_MODE: 'oidc' })).status).toBe(409)
    expect((await mint('/session/jwt', await signJwt(keys), { ...jwtEnv, WEB_SDK_JWT_ISSUER: '' })).status).toBe(500)
    const t = await signJwt(keys, { extra: { jti: 'j1' } })
    expect((await mint('/session/jwt', t, jwtEnv)).status).toBe(200)
    expect((await mint('/session/jwt', t, jwtEnv)).status).toBe(401)
  })
  it('scopes the session to the token tenant', async () => {
    const env = { ...jwtEnv, WEB_SDK_TENANTS: TENANTS }
    const res = await mint('/session/jwt', await signJwt(keys, { extra: acme }), env)
    expect(res.status).toBe(200)
    const { session } = (await res.json()) as { session: string }
    expect(await openWebSdkSession(session, SECRET)).toMatchObject({ tenant: 'acme' })
    expect((await mint('/session/jwt', await signJwt(keys, { extra: { tenant: 'acme' } }), env)).status).toBe(403)
    expect((await mint('/session/jwt', await signJwt(keys), env)).status).toBe(403)
  })
  it('forwards the token and tenant on /api, and ends the session when the tenant loses the origin', async () => {
    const upstream = vi.fn(async () => Response.json({ ok: true }))
    const env = { ...jwtEnv, WEB_SDK_TENANTS: TENANTS }
    const token = await signJwt(keys, { extra: acme })
    const { session } = (await (await mint('/session/jwt', token, env)).json()) as { session: string }
    vi.stubGlobal('fetch', upstream)
    const get = (e: Record<string, string>) => call(browser('/api/agents', { headers: { 'X-Edge-Session': session } }), e)
    expect((await get(env)).status).toBe(200)
    const sent = (upstream.mock.calls[0] as unknown[])[0] as Request
    expect(sent.headers.get('X-User-Access-Token')).toBe(token)
    expect(sent.headers.get('X-Agents-Tenant')).toBe('acme')
    const moved = JSON.stringify({ acme: { role: 'ACME_R', agents: ['DB.S.A'], origins: ['https://elsewhere.example'] } })
    expect((await get({ ...env, WEB_SDK_TENANTS: moved })).status).toBe(401)
    expect((await get(jwtEnv)).status).toBe(401)
  })
})

describe('POST /session/oidc', () => {
  const ISS = 'https://idp.example'
  const oidcEnv = () => ({ ...baseEnv, WEB_SDK_AUTH_MODE: 'oidc', WEB_SDK_OIDC_ISSUER: ISS, WEB_SDK_OIDC_AUDIENCE: AUDIENCE })
  const idp = () => {
    remote.keys = [keys.jwk]
    remote.down = false
    return vi.fn(async () => Response.json({ issuer: ISS, jwks_uri: `${ISS}/keys` }))
  }
  it('verifies against the discovered JWKS without a lifetime cap', async () => {
    vi.stubGlobal('fetch', idp())
    const token = await signJwt(keys, { iss: ISS, expInS: 3600 })
    const res = await mint('/session/oidc', token, oidcEnv())
    expect(res.status).toBe(200)
    const { session } = (await res.json()) as { session: string }
    expect(await openWebSdkSession(session, SECRET)).toEqual({ m: 'oidc', tok: token, po: PARENT })
  })
  it('503s when the IdP is down and 409s in another mode', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    expect((await mint('/session/oidc', await signJwt(keys, { iss: ISS }), oidcEnv())).status).toBe(503)
    expect((await mint('/session/oidc', await signJwt(keys, { iss: ISS }), jwtEnv)).status).toBe(409)
  })
})
