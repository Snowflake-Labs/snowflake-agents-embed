// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Maps a verified SAP user to the Snowflake LOGIN_NAME the edge signs for. SAP_USER_MAP (keyed
// `<SID>/<client>/<BNAME>`) wins; with SAP_MAP_EMAIL=1 the email claim of the ABAP JWT is the fallback.
// A missing mapping fails closed: the edge never guesses an identity from a user name.

export type LoginFailure = 'unmapped'
export type LoginResult = { ok: true; login: string; key: string } | { ok: false; reason: LoginFailure; key: string }

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/

/** The parsed override map; malformed JSON is a config error (null), not an empty map. */
export function parseUserMap(raw: string | undefined): Map<string, string> | null {
  if (!raw?.trim()) return new Map()
  try {
    const v = JSON.parse(raw) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const map = new Map<string, string>()
    for (const [k, login] of Object.entries(v)) {
      if (typeof login !== 'string' || !login.trim()) return null
      map.set(k.toUpperCase(), login.trim())
    }
    return map
  } catch {
    return null
  }
}

/** `S4H/100/ALICE`; also the per-user history key. SAP user names are case-insensitive, so it is upper case. */
export function userKey(sid: string, client: string, bname: string): string {
  return `${sid}/${client}/${bname}`.toUpperCase()
}

export function resolveLogin(
  who: { sid: string; client: string; sub: string; email: string | null },
  userMap: Map<string, string>,
  mapEmail: boolean,
): LoginResult {
  const key = userKey(who.sid, who.client, who.sub)
  const mapped = userMap.get(key)
  if (mapped) return { ok: true, login: mapped, key }
  if (mapEmail && who.email && EMAIL_RE.test(who.email)) return { ok: true, login: who.email, key }
  return { ok: false, reason: 'unmapped', key }
}
