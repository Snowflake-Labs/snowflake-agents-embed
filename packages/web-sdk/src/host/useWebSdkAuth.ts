// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Mints an edge session for the mode the edge reports (/session/info). Token modes ask the page for
// a fresh token over the bridge on every mint, so a refresh or a 401 re-mint never reuses one.
import { useCallback } from 'react'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { BridgeRejection, type TokenData } from '@snowflake-agents/web-sdk/protocol'
import { refreshServerConfig } from '../web/config.js'
import { getBridge } from './bridge.js'
import { setWebSdkOnUnauthorized } from './hostAdapter.js'
import { getEmbedState, type EdgeAuthMode } from './state.js'

export interface WebSdkAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  onRetry?: () => void
}

export type SignInFailure = 'no-provider' | 'provider' | 'bridge-timeout' | 'origin' | 'token' | 'mode' | 'server' | 'http'

export class SignInError extends Error {
  constructor(readonly kind: SignInFailure, message: string, readonly status?: number) {
    super(message)
    this.name = 'SignInError'
  }
}

export function isTokenMode(mode: EdgeAuthMode): boolean {
  return mode === 'embedder-jwt' || mode === 'oidc'
}

function httpFailure(status: number): SignInError {
  if (status === 403) return new SignInError('origin', 'origin', status)
  if (status === 401) return new SignInError('token', 'token', status)
  if (status === 409) return new SignInError('mode', 'mode', status)
  if (status >= 500) return new SignInError('server', 'server', status)
  return new SignInError('http', 'http', status)
}

const CONNECT_COPY = 'Could not connect to the agent service. Try again in a moment.'

/** User-facing copy per failure; the HTTP status is appended so an admin can match the troubleshooting guide. */
export function classifySignInError(err: unknown): string {
  if (!(err instanceof SignInError)) return CONNECT_COPY
  const code = err.status ? ` (HTTP ${err.status})` : ''
  switch (err.kind) {
    case 'no-provider':
      return 'This page did not configure sign-in for the agent. Ask the site owner to pass getToken to the SDK.'
    case 'provider':
      return `This page could not get a sign-in token: ${err.message.replace(/\.$/, '')}.`
    case 'bridge-timeout':
      return 'The page did not answer the sign-in request. Reload the page and try again.'
    case 'origin':
      return `The agent service refused this page${code}. Ask the site owner to add this origin to ALLOWED_EMBED_ORIGINS.`
    case 'token':
      return `The agent service did not accept your sign-in token${code}. Reload the page and try again.`
    case 'mode':
      return `The agent service is not set up for this sign-in method${code}. Ask the site owner to check WEB_SDK_AUTH_MODE.`
    case 'server':
      return `The agent service is unavailable${code}. Try again in a moment.`
    default:
      return `${CONNECT_COPY}${code}`
  }
}

function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
  })
}

/** Refresh at ~80% of the session's life: useTokenRefresh waits `expiresIn - 60` s. */
export function refreshWindow(expiresIn: number): number {
  return Math.floor(expiresIn * 0.8) + 60
}

function normalizeToken(reply: unknown): TokenData | null {
  if (typeof reply === 'string') return reply ? { token: reply } : null
  if (reply && typeof reply === 'object' && typeof (reply as TokenData).token === 'string' && (reply as TokenData).token) {
    const { token, expiresIn } = reply as TokenData
    return typeof expiresIn === 'number' && expiresIn > 0 ? { token, expiresIn } : { token }
  }
  return null
}

async function readSession(res: Response): Promise<{ session: string; expiresIn?: number }> {
  if (!res.ok) throw httpFailure(res.status)
  return (await res.json()) as { session: string; expiresIn?: number }
}

export async function mintSession(): Promise<MintResult> {
  const { mode, parentOrigin, hasTokenProvider } = getEmbedState()
  if (!isTokenMode(mode)) {
    const body = await readSession(await postJson('/session/service', { parentOrigin }))
    return { token: body.session, expiresIn: body.expiresIn }
  }
  if (!hasTokenProvider) throw new SignInError('no-provider', 'no getToken')
  let reply: unknown
  try {
    reply = await getBridge().request<unknown>('getToken')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new SignInError(e instanceof BridgeRejection ? 'provider' : 'bridge-timeout', msg)
  }
  const tok = normalizeToken(reply)
  if (!tok) throw new SignInError('provider', 'getToken returned no token')
  const body = await readSession(await postJson(mode === 'oidc' ? '/session/oidc' : '/session/jwt', { token: tok.token, parentOrigin }))
  const ttl = Math.min(body.expiresIn ?? tok.expiresIn ?? 900, tok.expiresIn ?? Infinity)
  return { token: body.session, expiresIn: refreshWindow(ttl) }
}

export function useWebSdkAuth(): WebSdkAuthState {
  const mint = useCallback(async (): Promise<MintResult> => {
    const result = await mintSession()
    // The server validated the kinds at boot, so custom:<name> kinds pass through unfiltered.
    void refreshServerConfig(result.token).catch(() => {})
    return result
  }, [])

  const auth = useTokenRefresh({
    mint,
    classifyError: (err) => {
      const message = classifySignInError(err)
      const status = err instanceof SignInError ? err.status : undefined
      try {
        getBridge().notify(status ? { type: 'authError', message, status } : { type: 'authError', message })
      } catch {
        // No bridge (tests, direct load): the in-frame error is enough.
      }
      return message
    },
    isRetryable: (err) => !(err instanceof SignInError && (err.kind === 'no-provider' || err.kind === 'mode' || err.kind === 'origin')),
    setOnUnauthorized: setWebSdkOnUnauthorized,
    autoStart: true,
    scheduleRefresh: true,
    logTag: '[web-sdk-auth]',
  })

  return { token: auth.token, ready: !!auth.token, loading: auth.loading, error: auth.error, onRetry: auth.retry }
}
