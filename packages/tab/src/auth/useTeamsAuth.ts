// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { useState, useEffect, useMemo, useCallback } from 'react'
import * as microsoftTeams from '@microsoft/teams-js'
import { refreshDelayMs, useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { resolveUserName, nameFromEntraToken, type UserNameSources } from './teamsUserName.js'
import { setTabEdgeSession, setTabOnUnauthorized } from '../host/hostAdapter.js'

export { refreshDelayMs }

/** Teams SSO itself refused; retrying the OBO exchange cannot fix this. */
class TeamsSsoError extends Error {}

// Maps the handful of failure causes a user can actually act on to plain-language copy.
// Everything else (unrecognized AADSTS codes, network errors, the raw OBO 401 body) falls
// back to a generic message rather than showing Entra's machine-readable string verbatim.
export function classifyAuthError(message: string): string {
  if (message.includes('ERR_JWT_EXPIRED')) {
    return 'Your Teams sign-in session has expired. Sign out of Teams and sign back in, then retry.'
  }
  if (message.includes('AADSTS65001')) {
    return "You haven't consented to this app yet. Ask your Teams admin to approve it, or try signing in again."
  }
  if (message.includes('AADSTS700016')) {
    return 'This app is not set up correctly for your organization. Contact your Snowflake admin.'
  }
  if (/network|fetch|timeout/i.test(message)) {
    return "Couldn't reach Snowflake — check your connection and try again."
  }
  return "Couldn't sign you in. Try again in a moment, or contact your Snowflake admin if this persists."
}

function errorFromExchangeBody(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>
    if (typeof rec.code === 'string' && rec.code) return rec.code
    if (typeof rec.error === 'string' && rec.error) return rec.error
  }
  return fallback
}

function isExpiredJwtError(body: unknown): boolean {
  return Boolean(
    body
    && typeof body === 'object'
    && (body as Record<string, unknown>).code === 'ERR_JWT_EXPIRED',
  )
}

export function useTeamsAuth() {
  // Raw name inputs are kept separate and resolved on render so precedence is
  // deterministic no matter which async source (Teams context vs token exchange) lands first.
  const [teamsUser, setTeamsUser] = useState<UserNameSources>({})
  const [tokenName, setTokenName] = useState<string | undefined>()

  const mint = useCallback(async (): Promise<MintResult> => {
    // Token exchange runs on the no-auth edge (same-origin edge Worker by default);
    // agent run goes to SPCS. Keeping them on separate bases is deliberate: the SPCS
    // ingress login wall would break token exchange (see docs/superpowers spec §393-400).
    const spcsBase = import.meta.env.VITE_SPCS_BASE ?? ''
    const edgeBase = import.meta.env.VITE_EDGE_BASE ?? ''

    // local-pat mode: skip Teams SSO and hand the local server a PAT directly.
    // Mirrors the server's local-pat branch (routes/token.ts) and the CI smoke test.
    if (import.meta.env.VITE_AUTH_MODE === 'local-pat') {
      const res = await fetch(`${spcsBase}/api/token/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Snowflake-Pat': import.meta.env.VITE_SNOWFLAKE_PAT ?? '',
        },
        body: JSON.stringify({}),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(errorFromExchangeBody(body, 'token exchange failed'))
      }
      const { snowflakeToken, expiresIn } = await res.json()
      return { token: snowflakeToken, expiresIn }
    }

    // Split from the OBO exchange below so a log line (and the no-retry decision) can tell
    // "user never got past Teams SSO" apart from "Teams SSO succeeded but the server-side
    // OBO leg failed" - the two have different remedies.
    let entraToken: string
    try {
      await microsoftTeams.app.initialize()
      entraToken = await microsoftTeams.authentication.getAuthToken()
    } catch (err: any) {
      console.warn(`[useTeamsAuth] Teams SSO failed: ${err?.message ?? err}`)
      throw new TeamsSsoError(err?.message ?? String(err))
    }
    const exchange = (token: string) => fetch(`${edgeBase}/token/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entraToken: token }),
    })

    let res = await exchange(entraToken)
    if (!res.ok) {
      let body = await res.json().catch(() => null)
      if (isExpiredJwtError(body)) {
        // Teams owns the SSO-token cache and exposes no force-refresh flag. A second
        // request with silent=false lets the host prompt/renew instead of restricting
        // itself to its stale silent cache. Retry exactly once to avoid request loops.
        entraToken = await microsoftTeams.authentication.getAuthToken({ silent: false })
        res = await exchange(entraToken)
        if (!res.ok) body = await res.json().catch(() => null)
      }
      if (!res.ok) throw new Error(errorFromExchangeBody(body, 'OBO exchange failed'))
    }
    // Claims are a display-only fallback for when the Teams context has no displayName;
    // the edge still verifies this same token before exchanging it.
    setTokenName(nameFromEntraToken(entraToken))
    // The Snowflake token stays at the edge (inside the encrypted session). The browser's
    // "token" is that opaque session: enough to prove it is authenticated, useless elsewhere.
    const { expiresIn, edgeSession } = await res.json()
    if (typeof edgeSession !== 'string' || !edgeSession) throw new Error('token exchange returned no session')
    setTabEdgeSession(edgeSession)
    return { token: edgeSession, expiresIn }
  }, [])

  const auth = useTokenRefresh({
    mint,
    classifyError: (err: any) => classifyAuthError(err?.message ?? String(err)),
    isRetryable: (err) => !(err instanceof TeamsSsoError),
    setOnUnauthorized: setTabOnUnauthorized,
    logTag: '[useTeamsAuth]',
  })

  // Independent of the token-refresh cycle above so a token refresh never resets it.
  // Runs in local-pat mode too, so a sideloaded dev build still greets by name; outside a
  // Teams host (plain browser dev server) initialize/getContext rejects and the sources
  // stay empty, matching the "date-only" fallback the preamble is built to handle.
  useEffect(() => {
    microsoftTeams.app.initialize()
      .then(() => microsoftTeams.app.getContext())
      .then((ctx) => setTeamsUser({
        displayName: ctx.user?.displayName,
        userPrincipalName: ctx.user?.userPrincipalName,
        loginHint: ctx.user?.loginHint,
      }))
      .catch(() => { /* leave empty - the date-only preamble still ships */ })
  }, [])

  const currentUserName = useMemo(
    () => resolveUserName({ ...teamsUser, tokenName }),
    [teamsUser, tokenName],
  )

  return { edgeSession: auth.token, error: auth.error, loading: auth.loading, currentUserName, retry: auth.retry }
}
