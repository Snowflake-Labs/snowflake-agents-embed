// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose'

export const EDGE_SESSION_HEADER = 'X-Edge-Session'
export const EDGE_SESSION_MAX_TTL_S = 3600
const TOKEN_SKEW_S = 30

const MIN_SECRET_BYTES = 32

export interface EdgeSessionCodecOptions<C> {
  /** JWT `iss`, checked on open. */
  issuer: string
  /** HKDF salt. A distinct salt per host gives a distinct key, so one host's session never opens on another. */
  salt: string
  /** HKDF info string. */
  info?: string
  /** Claims to the JWT payload. */
  encode: (claims: C) => Record<string, unknown>
  /** JWT payload to claims, or null when the payload is not a usable session. */
  decode: (payload: JWTPayload) => C | null
}

export interface EdgeSessionCodec<C> {
  sign(claims: C, secret: string, ttlS?: number): Promise<string>
  open(token: string, secret: string): Promise<C | null>
}

/** HKDF-SHA256 with a purpose-specific info string, so the key is never reusable for another purpose. */
async function deriveKey(secret: string, salt: string, info: string): Promise<Uint8Array> {
  const enc = new TextEncoder()
  if (enc.encode(secret).byteLength < MIN_SECRET_BYTES) {
    throw new Error('EDGE_SESSION_SECRET must be at least 32 bytes')
  }
  const ikm = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(info) },
    ikm,
    256,
  )
  return new Uint8Array(bits)
}

/** Session lifetime: an hour, but never outliving the token it carries. */
export function edgeSessionTtlS(tokenExpiresInS: number): number {
  return Math.max(1, Math.min(EDGE_SESSION_MAX_TTL_S, Math.floor(tokenExpiresInS) - TOKEN_SKEW_S))
}

/**
 * Encrypted (JWE, dir + A256GCM) rather than merely signed, so the browser can hold the
 * session as an opaque bearer handle while any credential inside stays server-side.
 */
export function createEdgeSessionCodec<C>(opts: EdgeSessionCodecOptions<C>): EdgeSessionCodec<C> {
  const info = opts.info ?? 'edge-session/v1'
  const key = (secret: string) => deriveKey(secret, opts.salt, info)
  return {
    async sign(claims, secret, ttlS = EDGE_SESSION_MAX_TTL_S) {
      return new EncryptJWT(opts.encode(claims))
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setIssuer(opts.issuer)
        .setIssuedAt()
        .setExpirationTime(`${ttlS}s`)
        .encrypt(await key(secret))
    },
    async open(token, secret) {
      try {
        const { payload } = await jwtDecrypt(token, await key(secret), {
          issuer: opts.issuer,
          keyManagementAlgorithms: ['dir'],
          contentEncryptionAlgorithms: ['A256GCM'],
        })
        return opts.decode(payload)
      } catch {
        return null
      }
    },
  }
}
