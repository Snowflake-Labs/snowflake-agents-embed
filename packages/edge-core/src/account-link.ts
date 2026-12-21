// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Per-user account links held at the edge, for hosts whose bot path carries no user token.
//
// A user links once through a browser flow; the edge then keeps a sealed refresh token in KV and
// injects a fresh Snowflake (or IdP) access token on each bot turn. The server never sees the
// refresh token. The host supplies the issuer, HKDF salt and the refresh call, so one host's
// records, codes and state cookies never open on another.

import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose'

export const LINK_CODE_TTL_S = 600
export const LINK_TTL_S = 60 * 60 * 24 * 90
export const OAUTH_STATE_TTL_S = 600
/** A cached access token is reused until this many seconds before it expires. */
export const ACCESS_REUSE_MARGIN_S = 120

const MIN_SECRET_BYTES = 32

export interface KvLike {
  get(key: string): Promise<string | null>
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  /**
   * Atomic first-writer-wins put: true only when the key was absent (or expired). Stores that have
   * it (SQLite) make link codes strictly single use; Workers KV has no such primitive and falls
   * back to read-then-write, which is best effort across colos.
   */
  putIfAbsent?(key: string, value: string, opts?: { expirationTtl?: number }): Promise<boolean>
}

/** The host's identity for a user: `t` is the tenant or workspace id, `u` the user id in it. */
export interface LinkIdentity {
  t: string
  u: string
}

export interface LinkRecord {
  /** Refresh token. */
  rt: string
  /** Cached access token. */
  at: string
  /** Access-token expiry, epoch seconds. */
  atExp: number
}

export interface RefreshResult {
  accessToken: string
  /** Seconds until the new access token expires. */
  expiresIn: number
  /** A rotated refresh token, when the IdP issues one. */
  refreshToken?: string
}

export type RefreshFn = (refreshToken: string) => Promise<RefreshResult>

/** The IdP rejected the refresh token for good (revoked, expired, password change): unlink. */
export class PermanentRefreshError extends Error {
  readonly permanent = true
  constructor(message = 'refresh token rejected') {
    super(message)
    this.name = 'PermanentRefreshError'
  }
}

/** A blip (network, 5xx, throttling): keep the link and let the caller retry. */
export class TransientRefreshError extends Error {
  readonly permanent = false
  constructor(message = 'refresh failed, retry later') {
    super(message)
    this.name = 'TransientRefreshError'
  }
}

/** `reason` says why there is no token: no record, a record that does not open (other secret or identity), or a refresh the IdP refused. */
export type LinkedToken = { linked: true; token: string } | { linked: false; reason: 'missing' | 'unreadable' | 'refused'; detail?: string }

export interface AccountLinkOptions {
  /** JWT `iss` for stored records; codes use `<issuer>-code`. */
  issuer: string
  /** HKDF salt. Pick a distinct one per host. */
  salt: string
  /** KV key prefix; records live at `<prefix>:<t>:<u>`, used codes at `jti:<id>`. Default `link`. */
  keyPrefix?: string
  /** Name of the secret, for error messages. Default `BOT_LINK_SECRET`. */
  secretName?: string
}

export interface AccountLink {
  linkKey(id: LinkIdentity): string
  mintLinkCode(id: LinkIdentity, secret: string): Promise<string>
  /** Checks a code without using it up. */
  openLinkCode(code: string, secret: string): Promise<(LinkIdentity & { jti: string }) | null>
  /** Marks a code used; false when it was already used. */
  consumeJti(kv: KvLike, jti: string): Promise<boolean>
  sealLink(record: LinkRecord, id: LinkIdentity, secret: string): Promise<string>
  /** Opens a sealed record, or null when it does not decrypt or belongs to another identity. */
  openLink(sealed: string, id: LinkIdentity, secret: string): Promise<LinkRecord | null>
  saveLink(kv: KvLike, id: LinkIdentity, record: LinkRecord, secret: string): Promise<void>
  hasLink(kv: KvLike, id: LinkIdentity, secret: string): Promise<boolean>
  unlink(kv: KvLike, id: LinkIdentity): Promise<void>
  /**
   * A valid access token for a linked user, refreshing (and storing a rotated refresh token)
   * near expiry. A PermanentRefreshError unlinks and returns `{ linked: false }`; any other
   * error, TransientRefreshError included, is rethrown so the user is not told to re-link.
   */
  getLinkedToken(kv: KvLike, id: LinkIdentity, secret: string, refresh: RefreshFn, nowS?: number): Promise<LinkedToken>
}

async function hkdf(secret: string, secretName: string, salt: string, info: string): Promise<Uint8Array> {
  const enc = new TextEncoder()
  if (enc.encode(secret).byteLength < MIN_SECRET_BYTES) {
    throw new Error(`${secretName} must be at least 32 bytes`)
  }
  const ikm = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(info) },
    ikm,
    256,
  )
  return new Uint8Array(bits)
}

const JWE_HEADER = { alg: 'dir', enc: 'A256GCM' } as const
const JWE_OPEN = { keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'] }

async function decrypt(token: string, key: Uint8Array, issuer: string): Promise<JWTPayload | null> {
  try {
    return (await jwtDecrypt(token, key, { issuer, ...JWE_OPEN })).payload
  } catch {
    return null
  }
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

export function createAccountLink(opts: AccountLinkOptions): AccountLink {
  const prefix = opts.keyPrefix ?? 'link'
  const secretName = opts.secretName ?? 'BOT_LINK_SECRET'
  const codeIssuer = `${opts.issuer}-code`
  const linkKeyFor = (secret: string) => hkdf(secret, secretName, opts.salt, 'account-link/v1')
  const codeKeyFor = (secret: string) => hkdf(secret, secretName, opts.salt, 'link-code/v1')
  const jtiKey = (jti: string) => `jti:${jti}`
  // KV has no compare-and-set, so cross-isolate consume is best-effort; codes are also
  // identity-bound and short-lived. This set closes the same-isolate get-then-put race.
  const inflight = new Set<string>()

  const api: AccountLink = {
    linkKey: (id) => `${prefix}:${id.t}:${id.u}`,

    async mintLinkCode(id, secret) {
      return new EncryptJWT({ t: id.t, u: id.u })
        .setProtectedHeader(JWE_HEADER)
        .setIssuer(codeIssuer)
        .setJti(crypto.randomUUID())
        .setIssuedAt()
        .setExpirationTime(`${LINK_CODE_TTL_S}s`)
        .encrypt(await codeKeyFor(secret))
    },

    async openLinkCode(code, secret) {
      const p = await decrypt(code, await codeKeyFor(secret), codeIssuer)
      if (!p || !str(p.jti) || !str(p.t) || !str(p.u)) return null
      return { t: p.t, u: p.u, jti: p.jti }
    },

    async consumeJti(kv, jti) {
      if (inflight.has(jti)) return false
      inflight.add(jti)
      try {
        if (kv.putIfAbsent) return await kv.putIfAbsent(jtiKey(jti), '1', { expirationTtl: LINK_CODE_TTL_S + 60 })
        if (await kv.get(jtiKey(jti))) return false
        await kv.put(jtiKey(jti), '1', { expirationTtl: LINK_CODE_TTL_S + 60 })
        return true
      } finally {
        inflight.delete(jti)
      }
    },

    async sealLink(record, id, secret) {
      return new EncryptJWT({ rt: record.rt, at: record.at, atExp: record.atExp, t: id.t, u: id.u })
        .setProtectedHeader(JWE_HEADER)
        .setIssuer(opts.issuer)
        .setIssuedAt()
        .encrypt(await linkKeyFor(secret))
    },

    async openLink(sealed, id, secret) {
      const p = await decrypt(sealed, await linkKeyFor(secret), opts.issuer)
      if (!p || typeof p.rt !== 'string' || typeof p.at !== 'string' || typeof p.atExp !== 'number') return null
      if (p.t !== id.t || p.u !== id.u) return null
      return { rt: p.rt, at: p.at, atExp: p.atExp }
    },

    async saveLink(kv, id, record, secret) {
      await kv.put(api.linkKey(id), await api.sealLink(record, id, secret), { expirationTtl: LINK_TTL_S })
    },

    async hasLink(kv, id, secret) {
      const sealed = await kv.get(api.linkKey(id))
      return !!sealed && !!(await api.openLink(sealed, id, secret))
    },

    async unlink(kv, id) {
      await kv.delete(api.linkKey(id))
    },

    async getLinkedToken(kv, id, secret, refresh, nowS = Math.floor(Date.now() / 1000)) {
      const sealed = await kv.get(api.linkKey(id))
      if (!sealed) return { linked: false, reason: 'missing' }
      const record = await api.openLink(sealed, id, secret)
      if (!record) {
        await api.unlink(kv, id)
        return { linked: false, reason: 'unreadable' }
      }
      if (record.atExp - ACCESS_REUSE_MARGIN_S > nowS) return { linked: true, token: record.at }
      try {
        const r = await refresh(record.rt)
        await api.saveLink(kv, id, { rt: r.refreshToken ?? record.rt, at: r.accessToken, atExp: nowS + r.expiresIn }, secret)
        return { linked: true, token: r.accessToken }
      } catch (err) {
        if (err instanceof PermanentRefreshError) {
          await api.unlink(kv, id)
          return { linked: false, reason: 'refused', detail: err.message }
        }
        throw err
      }
    },
  }
  return api
}

// ---- browser OAuth round trip (state cookie + PKCE) ----

export interface OAuthStateCodecOptions {
  /** JWT `iss`, checked on open. */
  issuer: string
  /** HKDF salt. Pick a distinct one per host. */
  salt: string
  /** Name of the secret, for error messages. Default `BOT_LINK_SECRET`. */
  secretName?: string
}

export interface OAuthStateCodec<S extends Record<string, unknown>> {
  /** Seals state (PKCE verifier, nonce, step) for a cookie; it expires in `ttlS`. */
  seal(state: S, secret: string, ttlS?: number): Promise<string>
  open(token: string, secret: string): Promise<S | null>
}

/** Encrypted so the PKCE verifier and nonce stay unreadable in the browser that carries them. */
export function createOAuthStateCodec<S extends Record<string, unknown>>(
  opts: OAuthStateCodecOptions,
  validate: (payload: JWTPayload) => S | null,
): OAuthStateCodec<S> {
  const key = (secret: string) => hkdf(secret, opts.secretName ?? 'BOT_LINK_SECRET', opts.salt, 'oauth-state/v1')
  return {
    async seal(state, secret, ttlS = OAUTH_STATE_TTL_S) {
      return new EncryptJWT({ ...state })
        .setProtectedHeader(JWE_HEADER)
        .setIssuer(opts.issuer)
        .setIssuedAt()
        .setExpirationTime(`${ttlS}s`)
        .encrypt(await key(secret))
    },
    async open(token, secret) {
      const p = await decrypt(token, await key(secret), opts.issuer)
      return p ? validate(p) : null
    },
  }
}

function base64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A random URL-safe string with `bytes` bytes of entropy (nonces, state ids). */
export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)))
}

/** RFC 7636 S256 pair. */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(32)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: base64url(new Uint8Array(digest)) }
}
