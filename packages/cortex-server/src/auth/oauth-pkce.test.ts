import { describe, expect, it } from 'vitest'
import { generateVerifier, challengeFromVerifier, buildClientAssertionJwt } from './oauth-pkce.js'
import { generateKeyPair, exportPKCS8, decodeProtectedHeader, decodeJwt } from 'jose'

describe('generateVerifier', () => {
  it('produces a high-entropy, RFC 7636-legal (43-128 char) base64url string', () => {
    const v1 = generateVerifier()
    const v2 = generateVerifier()
    expect(v1).not.toEqual(v2)
    expect(v1.length).toBeGreaterThanOrEqual(43)
    expect(v1.length).toBeLessThanOrEqual(128)
    expect(v1).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe('challengeFromVerifier', () => {
  it('is the base64url(SHA-256(verifier)) — deterministic and distinct from the verifier', async () => {
    const verifier = generateVerifier()
    const c1 = await challengeFromVerifier(verifier)
    const c2 = await challengeFromVerifier(verifier)
    expect(c1).toEqual(c2)
    expect(c1).not.toEqual(verifier)
    expect(c1).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it('produces different challenges for different verifiers', async () => {
    const a = await challengeFromVerifier(generateVerifier())
    const b = await challengeFromVerifier(generateVerifier())
    expect(a).not.toEqual(b)
  })
})

describe('buildClientAssertionJwt', () => {
  it('signs an RS256 JWT with iss=sub=clientId, aud=tokenEndpoint, and a short expiry', async () => {
    const { privateKey } = await generateKeyPair('RS256')
    const pem = await exportPKCS8(privateKey)

    const jwt = await buildClientAssertionJwt('my-client-id', pem, 'https://acct.snowflakecomputing.com/oauth/token-request')

    const header = decodeProtectedHeader(jwt)
    expect(header.alg).toBe('RS256')

    const claims = decodeJwt(jwt)
    expect(claims.iss).toBe('my-client-id')
    expect(claims.sub).toBe('my-client-id')
    expect(claims.aud).toBe('https://acct.snowflakecomputing.com/oauth/token-request')
    expect(typeof claims.jti).toBe('string')
    expect(claims.exp).toBeGreaterThan(claims.iat as number)
    expect((claims.exp as number) - (claims.iat as number)).toBeLessThanOrEqual(5 * 60)
  })
})
