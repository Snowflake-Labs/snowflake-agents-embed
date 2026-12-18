// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Maps a FIT-verified Jira accountId to the Snowflake LOGIN_NAME the edge signs for. JIRA_USER_MAP wins;
// otherwise the user's own Jira token (x-forge-oauth-user, used once here and then dropped) reads
// /myself. A hidden or missing email fails closed: the edge never guesses an identity.

export type LoginFailure = 'no-user-token' | 'email-hidden' | 'unavailable'
export type LoginResult = { ok: true; login: string } | { ok: false; reason: LoginFailure }
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/
const LOOKUP_TIMEOUT_MS = 5000

/** The parsed override map; malformed JSON is a config error (null), not an empty map. */
export function parseUserMap(raw: string | undefined): Map<string, string> | null {
  if (!raw?.trim()) return new Map()
  try {
    const v = JSON.parse(raw) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const map = new Map<string, string>()
    for (const [k, login] of Object.entries(v)) {
      if (typeof login !== 'string' || !login.trim()) return null
      map.set(k, login.trim())
    }
    return map
  } catch {
    return null
  }
}

export async function resolveLogin(
  accountId: string,
  apiBaseUrl: string,
  userToken: string | null,
  userMap: Map<string, string>,
  fetchFn: FetchFn = fetch,
): Promise<LoginResult> {
  const mapped = userMap.get(accountId)
  if (mapped) return { ok: true, login: mapped }
  if (!userToken) return { ok: false, reason: 'no-user-token' }
  let res: Response
  try {
    res = await fetchFn(`${apiBaseUrl.replace(/\/$/, '')}/rest/api/3/myself`, {
      headers: { Authorization: `Bearer ${userToken}`, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    return { ok: false, reason: res.status >= 500 || res.status === 429 ? 'unavailable' : 'no-user-token' }
  }
  const me = (await res.json().catch(() => null)) as { accountId?: unknown; emailAddress?: unknown } | null
  // The token must belong to the user the FIT names.
  if (!me || me.accountId !== accountId) return { ok: false, reason: 'no-user-token' }
  const email = typeof me.emailAddress === 'string' ? me.emailAddress.trim() : ''
  return EMAIL_RE.test(email) ? { ok: true, login: email } : { ok: false, reason: 'email-hidden' }
}
