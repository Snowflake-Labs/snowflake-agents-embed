// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Verifies the RS256 JWT an SAP system signs for the logged-on user (ICF /sap/bc/zsfagents/jwt, SSF_KRN_SIGN with
// the PSE of SSF application ZSFAGT). The edge pins each SAP system (`iss`, for example sap:S4H/100) to its own
// public keys: a static SPKI PEM, never a JWKS fetched from the SAP host (self-signed certificates, and a Worker
// cannot skip verification). A token is single use (jti) and short lived, and its sid/cli claims must match its iss.
import { decodeJwt, decodeProtectedHeader, importSPKI, jwtVerify, type KeyLike } from 'jose'
import type { SapEdgeEnv } from './origin'

const MIN_REMAINING_S = 30
const CLOCK_TOLERANCE_S = 30
/** The ABAP service mints for at most 5 minutes (default 2); anything longer is not one of ours. */
const MAX_TTL_S = 300
const REPLAY_MAX = 10_000

export interface VerifiedAbapJwt {
  iss: string
  /** The SAP user name (BNAME, upper case). */
  sub: string
  sid: string
  client: string
  email: string | null
  /** Seconds until the token expires. */
  expiresInS: number
}

export type JwtVerdict =
  | { ok: true; jwt: VerifiedAbapJwt }
  | { ok: false; reason: 'misconfigured' | 'invalid' | 'expiring' | 'replayed' }

export interface IssuerKeyConfig {
  kid?: string
  publicKey: string
}

/** The parsed SAP_JWT_ISSUERS; malformed or empty is a config error (null), not "no issuers". */
export function parseIssuers(raw: string | undefined): Map<string, IssuerKeyConfig[]> | null {
  if (!raw?.trim()) return null
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out = new Map<string, IssuerKeyConfig[]>()
  for (const [iss, cfg] of Object.entries(v)) {
    const keys = (cfg as { keys?: unknown } | null)?.keys
    if (!iss || !Array.isArray(keys) || !keys.length) return null
    const list: IssuerKeyConfig[] = []
    for (const k of keys) {
      const { kid, publicKey } = (k ?? {}) as { kid?: unknown; publicKey?: unknown }
      if (typeof publicKey !== 'string' || !publicKey.trim()) return null
      if (kid !== undefined && (typeof kid !== 'string' || !kid)) return null
      list.push({ ...(typeof kid === 'string' ? { kid } : {}), publicKey })
    }
    out.set(iss, list)
  }
  return out.size ? out : null
}

/** Looks like a JWS compact token; cheap pre-check before any crypto. */
export function looksLikeJwt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)
}

// Best effort: per process / per isolate, bounded, so a replay on another instance is not caught.
const seen = new Map<string, number>()

function replayed(iss: string, jti: string, exp: number, nowS: number): boolean {
  const id = `${iss}\n${jti}`
  const until = seen.get(id)
  if (until !== undefined && until > nowS) return true
  seen.delete(id)
  seen.set(id, exp)
  while (seen.size > REPLAY_MAX) seen.delete(seen.keys().next().value as string)
  return false
}

export function resetReplayCache(): void {
  seen.clear()
}

const keyCache = new Map<string, Promise<KeyLike>>()

function importKey(pem: string): Promise<KeyLike> {
  let p = keyCache.get(pem)
  if (!p) {
    p = importSPKI(pem.replace(/\\n/g, '\n'), 'RS256')
    p.catch(() => keyCache.delete(pem))
    keyCache.set(pem, p)
  }
  return p
}

export async function verifyAbapJwt(token: string, env: SapEdgeEnv, nowMs = Date.now()): Promise<JwtVerdict> {
  const issuers = parseIssuers(env.SAP_JWT_ISSUERS)
  const audience = env.SAP_JWT_AUDIENCE?.trim()
  if (!issuers || !audience) return { ok: false, reason: 'misconfigured' }

  // The unverified claims only select which configured key set to verify with; nothing is trusted until jwtVerify.
  let iss: string
  let kid: string | undefined
  try {
    const claimed = decodeJwt(token).iss
    if (typeof claimed !== 'string' || !issuers.has(claimed)) return { ok: false, reason: 'invalid' }
    iss = claimed
    kid = decodeProtectedHeader(token).kid
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  const configured = issuers.get(iss)!
  const candidates = kid ? configured.filter((k) => k.kid === kid) : configured.length === 1 ? configured : []
  if (candidates.length !== 1) return { ok: false, reason: 'invalid' }
  let key: KeyLike
  try {
    key = await importKey(candidates[0]!.publicKey)
  } catch {
    return { ok: false, reason: 'misconfigured' }
  }

  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['RS256'],
      issuer: iss,
      audience,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: new Date(nowMs),
      requiredClaims: ['exp', 'sub', 'iat', 'jti', 'sid', 'cli'],
    })
    const { sub, exp, iat, jti, sid, cli, email } = payload as Record<string, unknown>
    if (typeof sub !== 'string' || !sub || typeof exp !== 'number' || typeof iat !== 'number') return { ok: false, reason: 'invalid' }
    if (typeof jti !== 'string' || !jti || typeof sid !== 'string' || !sid || typeof cli !== 'string' || !cli) {
      return { ok: false, reason: 'invalid' }
    }
    // The user key (SAP_USER_MAP, history) is built from sid/cli, so they must name the system whose key signed the token:
    // a sandbox trusted next to production must not sign for sap:PRD/100 users, nor claim the XSUAA (Work Zone) namespace.
    if (sid.toUpperCase() === 'XSUAA' || iss !== `sap:${sid}/${cli}`) return { ok: false, reason: 'invalid' }
    if (exp - iat > MAX_TTL_S) return { ok: false, reason: 'invalid' }
    const expiresInS = Math.floor(exp - nowMs / 1000)
    if (expiresInS < MIN_REMAINING_S) return { ok: false, reason: 'expiring' }
    if (replayed(iss, jti, exp, Math.floor(nowMs / 1000))) return { ok: false, reason: 'replayed' }
    return {
      ok: true,
      jwt: { iss, sub, sid, client: cli, email: typeof email === 'string' && email ? email : null, expiresInS },
    }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}
