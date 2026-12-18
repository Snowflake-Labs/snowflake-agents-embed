// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Verifies a bearer token before the edge seals it into a session (defence in depth: Snowflake External
// OAuth verifies it again on every call). The key is a PEM or a JWKS URL; a JWKS outage is a 503, not a 401.
import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  errors,
  importSPKI,
  jwtVerify,
  type JWTPayload,
  type KeyLike,
} from 'jose'
import type { WebSdkEdgeEnv } from './origin'

const MIN_REMAINING_S = 60
export const CLOCK_TOLERANCE_S = 30
const DEFAULT_MAX_TTL_S = 900
const HARD_MAX_TTL_S = 3600
const ALGORITHMS = ['RS256', 'ES256'] as const
type Alg = (typeof ALGORITHMS)[number]

export type JwtFailure = 'misconfigured' | 'invalid' | 'expiring' | 'unavailable' | 'replayed'
export type JwtVerdict = { ok: true; payload: JWTPayload; expiresInS: number } | { ok: false; reason: JwtFailure }

export type KeySource = { pem: string } | { jwksUrl: string }

export interface VerifyOptions {
  key: KeySource
  issuer: string
  audience: string
  /** The parent origin the session will be bound to; an `origin` claim must equal it. */
  parentOrigin: string
  /** Longest accepted exp - iat, or undefined for no lifetime cap (IdP tokens). */
  maxTtlS?: number
  /** Refuse a second use of the same (iss, jti) while it is unexpired. */
  replayCheck?: boolean
  nowMs?: number
}

/** Looks like a JWS compact token; cheap pre-check before any crypto. */
export function looksLikeJwt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)
}

export function maxTtlS(env: Pick<WebSdkEdgeEnv, 'WEB_SDK_JWT_MAX_TTL_S'>): number | null {
  const raw = env.WEB_SDK_JWT_MAX_TTL_S?.trim()
  if (!raw) return DEFAULT_MAX_TTL_S
  const n = Number(raw)
  return Number.isInteger(n) && n >= 60 && n <= HARD_MAX_TTL_S ? n : null
}

/** An https JWKS URL, or a loopback http one for local dev. */
export function validJwksUrl(raw: string | undefined): URL | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    return u.protocol === 'https:' || (u.protocol === 'http:' && loopback) ? u : null
  } catch {
    return null
  }
}

const pemKeys = new Map<string, Promise<KeyLike>>()
const jwksSets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

function pemKey(pem: string, alg: Alg): Promise<KeyLike> {
  const id = `${alg}\n${pem}`
  let key = pemKeys.get(id)
  if (!key) {
    key = importSPKI(pem, alg)
    key.catch(() => pemKeys.delete(id))
    pemKeys.set(id, key)
  }
  return key
}

export function jwksFor(url: URL): ReturnType<typeof createRemoteJWKSet> {
  let set = jwksSets.get(url.href)
  if (!set) {
    set = createRemoteJWKSet(url, { timeoutDuration: 5000, cooldownDuration: 30_000, cacheMaxAge: 600_000 })
    jwksSets.set(url.href, set)
  }
  return set
}

// Best effort: per process / per isolate, bounded, so a replay on another instance is not caught.
const REPLAY_MAX = 10_000
const seen = new Map<string, number>()

function replayed(iss: string, jti: string, exp: number, nowS: number): boolean {
  const id = `${iss}\n${jti}`
  const until = seen.get(id)
  if (until !== undefined && until > nowS) return true
  seen.delete(id)
  seen.set(id, exp)
  while (seen.size > REPLAY_MAX) {
    const oldest = seen.keys().next().value as string
    seen.delete(oldest)
  }
  return false
}

export function resetJwtCachesForTest(): void {
  pemKeys.clear()
  jwksSets.clear()
  seen.clear()
}

function isOutage(err: unknown): boolean {
  if (err instanceof errors.JWKSTimeout || err instanceof errors.JWKSInvalid) return true
  // A fetch failure or a non-200 from the JWKS endpoint surfaces as a non-JOSE error or JOSEError itself.
  return !(err instanceof errors.JOSEError) || err.constructor === errors.JOSEError
}

export async function verifyBearer(token: string, opts: VerifyOptions): Promise<JwtVerdict> {
  const nowMs = opts.nowMs ?? Date.now()
  const nowS = nowMs / 1000
  let alg: Alg
  try {
    const header = decodeProtectedHeader(token)
    if (!ALGORITHMS.includes(header.alg as Alg)) return { ok: false, reason: 'invalid' }
    alg = header.alg as Alg
  } catch {
    return { ok: false, reason: 'invalid' }
  }

  let payload: JWTPayload
  try {
    const verifyOpts = {
      algorithms: [...ALGORITHMS],
      issuer: opts.issuer,
      audience: opts.audience,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: new Date(nowMs),
      requiredClaims: ['iss', 'aud', 'sub', 'exp', 'iat'],
    }
    if ('pem' in opts.key) {
      let key: KeyLike
      try {
        key = await pemKey(opts.key.pem, alg)
      } catch {
        return { ok: false, reason: 'misconfigured' }
      }
      payload = (await jwtVerify(token, key, verifyOpts)).payload
    } else {
      const url = validJwksUrl(opts.key.jwksUrl)
      if (!url) return { ok: false, reason: 'misconfigured' }
      payload = (await jwtVerify(token, jwksFor(url), verifyOpts)).payload
    }
  } catch (err) {
    return { ok: false, reason: 'jwksUrl' in opts.key && isOutage(err) ? 'unavailable' : 'invalid' }
  }

  const { sub, exp, iat } = payload
  if (typeof sub !== 'string' || !sub || typeof exp !== 'number' || typeof iat !== 'number') {
    return { ok: false, reason: 'invalid' }
  }
  if (iat > nowS + CLOCK_TOLERANCE_S) return { ok: false, reason: 'invalid' }
  if (opts.maxTtlS !== undefined && exp - iat > opts.maxTtlS) return { ok: false, reason: 'invalid' }
  if (payload.origin !== undefined && payload.origin !== opts.parentOrigin) return { ok: false, reason: 'invalid' }
  const expiresInS = Math.floor(exp - nowS)
  if (expiresInS < MIN_REMAINING_S) return { ok: false, reason: 'expiring' }
  if (opts.replayCheck && typeof payload.jti === 'string' && payload.jti) {
    if (replayed(opts.issuer, payload.jti, exp, nowS)) return { ok: false, reason: 'replayed' }
  }
  return { ok: true, payload, expiresInS }
}

/** The embedder-jwt verifier settings, or null when they are incomplete. */
export function embedderJwtSettings(env: WebSdkEdgeEnv): { key: KeySource; issuer: string; audience: string; maxTtlS: number } | null {
  const pem = env.WEB_SDK_JWT_PUBLIC_KEY?.replace(/\\n/g, '\n').trim()
  const jwksUrl = env.WEB_SDK_JWT_JWKS_URL?.trim()
  const ttl = maxTtlS(env)
  if (!env.WEB_SDK_JWT_ISSUER || !env.WEB_SDK_JWT_AUDIENCE || ttl === null) return null
  if (!!pem === !!jwksUrl) return null // exactly one key source
  return {
    key: pem ? { pem } : { jwksUrl: jwksUrl as string },
    issuer: env.WEB_SDK_JWT_ISSUER,
    audience: env.WEB_SDK_JWT_AUDIENCE,
    maxTtlS: ttl,
  }
}
