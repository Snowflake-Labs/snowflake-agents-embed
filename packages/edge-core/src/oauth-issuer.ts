// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Mints the short-lived RS256 JWTs a Snowflake EXTERNAL_OAUTH (TYPE = CUSTOM) integration accepts, for
// hosts whose own identity assertion cannot be forwarded (it lives too briefly or names the wrong subject).
// The edge verifies the host assertion first; this module only signs. Snowflake trusts the public half via
// EXTERNAL_OAUTH_RSA_PUBLIC_KEY (+ _2 for rotation) or EXTERNAL_OAUTH_JWS_KEYS_URL pointing at jwks().
import { exportJWK, importPKCS8, SignJWT, type JWK, type KeyLike } from 'jose'

export const ISSUED_TOKEN_MAX_TTL_S = 600
const ALG = 'RS256'
// A 2048-bit modulus is 256 bytes, 342 base64url characters.
const MIN_MODULUS_B64 = 342
const MAX_SUBJECT_LEN = 256
// An unquoted Snowflake identifier; quoted role names are not supported in a session:role scope here.
const ROLE_RE = /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/
const KID_RE = /^[\w.-]{1,64}$/

export interface IssuerKey {
  kid: string
  /** PKCS#8 PEM; literal `\n` sequences (as stored in a single-line secret) are accepted. */
  privateKeyPem: string
}

export interface OAuthIssuerOptions {
  /** `iss`; must equal EXTERNAL_OAUTH_ISSUER. */
  issuer: string
  /** `aud`; must be in EXTERNAL_OAUTH_AUDIENCE_LIST. */
  audience: string
  /** The first key signs; the rest are published only, so a rotation never invalidates live tokens. */
  keys: [IssuerKey, ...IssuerKey[]]
  ttlS?: number
}

export interface IssuedToken {
  token: string
  expiresInS: number
}

export interface OAuthIssuer {
  /** `sub` maps to LOGIN_NAME; `role` becomes the `session:role:<role>` scope. */
  mint(subject: string, role: string, nowMs?: number): Promise<IssuedToken>
  jwks(): Promise<{ keys: JWK[] }>
}

interface LoadedKey {
  kid: string
  privateKey: KeyLike
  publicJwk: JWK
}

async function loadKey(key: IssuerKey): Promise<LoadedKey> {
  if (!KID_RE.test(key.kid)) throw new Error('issuer key id is invalid')
  const pem = key.privateKeyPem.replace(/\\n/g, '\n').trim()
  const privateKey = await importPKCS8(pem, ALG, { extractable: true })
  const { kty, n, e } = await exportJWK(privateKey)
  if (kty !== 'RSA' || !n || !e || n.length < MIN_MODULUS_B64) throw new Error('issuer key must be RSA, 2048 bits or more')
  return { kid: key.kid, privateKey, publicJwk: { kty, n, e, kid: key.kid, alg: ALG, use: 'sig' } }
}

function validSubject(subject: string): boolean {
  return subject.length > 0 && subject.length <= MAX_SUBJECT_LEN && subject.trim() === subject && !/[\p{Cc}]/u.test(subject)
}

export function createOAuthIssuer(opts: OAuthIssuerOptions): OAuthIssuer {
  if (!opts.issuer || !opts.audience) throw new Error('issuer and audience are required')
  const ttlS = opts.ttlS ?? ISSUED_TOKEN_MAX_TTL_S
  if (!Number.isInteger(ttlS) || ttlS < 60 || ttlS > ISSUED_TOKEN_MAX_TTL_S) {
    throw new Error(`issued token TTL must be 60-${ISSUED_TOKEN_MAX_TTL_S} s`)
  }
  if (new Set(opts.keys.map((k) => k.kid)).size !== opts.keys.length) throw new Error('issuer key ids must be unique')
  // Imported once per isolate; a bad key rejects every mint rather than being retried per request.
  const loaded = Promise.all(opts.keys.map(loadKey))
  // mint() and jwks() surface the error; without this a key nobody has used yet is an unhandled rejection.
  loaded.catch(() => {})

  return {
    async mint(subject, role, nowMs = Date.now()) {
      if (!validSubject(subject)) throw new Error('subject is invalid')
      if (!ROLE_RE.test(role)) throw new Error('role is invalid')
      const [active] = await loaded
      const iat = Math.floor(nowMs / 1000)
      const token = await new SignJWT({ scp: `session:role:${role}` })
        .setProtectedHeader({ alg: ALG, kid: active.kid, typ: 'JWT' })
        .setIssuer(opts.issuer)
        .setAudience(opts.audience)
        .setSubject(subject)
        .setIssuedAt(iat)
        .setNotBefore(iat)
        .setExpirationTime(iat + ttlS)
        .setJti(crypto.randomUUID())
        .sign(active.privateKey)
      return { token, expiresInS: ttlS }
    },
    async jwks() {
      return { keys: (await loaded).map((k) => k.publicJwk) }
    },
  }
}
