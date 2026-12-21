import { useCallback, useEffect, useRef, useState } from 'react'
import { hostStorage } from '@snowflake-agents-embed/chat-core/host/storage'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { pollOAuthPopup } from '@snowflake-agents-embed/chat-core/host/oauthPopup'
import { isSigmaDirectMode, setOnUnauthorized, setSigmaDirectMode } from '../host/hostAdapter.js'
import { refreshCeilingWithin } from '../sigma/adminCeiling.js'

export const SID_KEY = 'agents-embed-sigma-oauth-sid'
export const POLL_MS = 1500
export const POLL_TIMEOUT_MS = 10 * 60 * 1000
/** Upper bound on waiting for the admin ceiling before the chat goes ready. */
export const CEILING_WAIT_MS = 5000
export const SIGN_IN_COPY = 'Sign in to Snowflake to chat from this workbook.'
export const CONNECT_COPY = 'Could not connect to the agent service. Try again in a moment.'

export interface SigmaAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  onRetry?: () => void
}

export function isOAuthMode(mode: string): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

function authMode(): string {
  return (import.meta.env.VITE_SIGMA_AUTH_MODE as string | undefined) ?? 'snowflake-oauth'
}

/**
 * Direct mode (no edge: the sid or nothing is the credential) is for local dev and the harness
 * bundle only. A production build treats a 404 from /session/* as a failed sign-in, so a missing
 * or misrouted edge can never downgrade the plugin to sending the sid itself.
 */
export function directModeAllowed(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_SIGMA_ALLOW_DIRECT === '1'
}

/** The broker no longer knows the sid; only an interactive sign-in can recover. */
export class SidGoneError extends Error {}

type Established = { status: 'done'; result: MintResult } | { status: 'pending' | 'dead' }

function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function pollSid(request: { sid: string; code?: string }): Promise<'done' | 'pending' | 'dead'> {
  try {
    const res = await postJson('/oauth/poll', request)
    if (res.status === 404 || res.status === 400) return 'dead'
    if (!res.ok) return 'pending'
    const body = (await res.json()) as { done?: boolean }
    return body.done ? 'done' : 'pending'
  } catch {
    return 'pending'
  }
}

/**
 * Trade a signed-in sid for an edge session (the edge polls the broker itself). A 404 means no
 * edge is in front: where allowed, fall back to direct mode and use the sid as the credential.
 * A new sign-in also sends the completion code the popup posted; a stored sid needs none.
 */
export async function establish(sid: string, code?: string): Promise<Established> {
  const request = code ? { sid, code } : { sid }
  if (!isSigmaDirectMode()) {
    let res: Response
    try {
      res = await postJson('/session/oauth', request)
    } catch {
      return { status: 'pending' }
    }
    if (res.ok) {
      const body = (await res.json()) as { session: string; expiresIn?: number }
      return { status: 'done', result: { token: body.session, expiresIn: body.expiresIn } }
    }
    if (res.status === 410 || res.status === 400) return { status: 'dead' }
    if (res.status !== 404) return { status: 'pending' }
    if (!directModeAllowed()) return { status: 'dead' }
    setSigmaDirectMode(true)
  }
  const status = await pollSid(request)
  return status === 'done' ? { status, result: { token: sid } } : { status }
}

export async function remintSid(): Promise<MintResult> {
  const store = hostStorage('session')
  const sid = store.getItem(SID_KEY)
  if (!sid) throw new SidGoneError('no stored sid')
  const res = await postJson('/oauth/refresh', { sid })
  if (res.status >= 400 && res.status < 500) {
    store.removeItem(SID_KEY)
    throw new SidGoneError(`refresh rejected (${res.status})`)
  }
  if (!res.ok) throw new Error(`refresh failed (${res.status})`)
  const next = await establish(sid)
  if (next.status === 'done') return next.result
  if (next.status === 'dead') {
    store.removeItem(SID_KEY)
    throw new SidGoneError('session refused')
  }
  throw new Error('session pending')
}

/** Service modes: the edge mints an origin-bound session; with no edge the server needs none. */
export async function mintServiceSession(): Promise<MintResult> {
  if (isSigmaDirectMode()) return { token: '' }
  const res = await postJson('/session/service', {})
  if (res.status === 404 && directModeAllowed()) {
    setSigmaDirectMode(true)
    return { token: '' }
  }
  if (!res.ok) throw new Error(`session failed (${res.status})`)
  const body = (await res.json()) as { session: string; expiresIn?: number }
  // The pre-render ceiling fetch had no session (401 behind a required edge session); load it now, before ready.
  await refreshCeilingWithin(body.session, CEILING_WAIT_MS)
  return { token: body.session, expiresIn: body.expiresIn }
}

export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function handleFor(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function useSigmaAuth(): SigmaAuthState {
  const oauth = isOAuthMode(authMode())
  const [flowLoading, setFlowLoading] = useState(false)
  const [flowError, setFlowError] = useState<string | null>(null)
  const stopPoll = useRef<(() => void) | undefined>(undefined)
  // OAuth: the sid arrives out-of-band (stored sid or the sign-in popup) and the shared hook owns
  // the deduped 401 remint through /oauth/refresh. Service modes mint on mount and ahead of expiry.
  const auth = useTokenRefresh({
    mint: oauth ? remintSid : mintServiceSession,
    classifyError: () => (oauth ? SIGN_IN_COPY : CONNECT_COPY),
    isRetryable: (err) => !(err instanceof SidGoneError),
    setOnUnauthorized,
    autoStart: !oauth,
    scheduleRefresh: !oauth,
    logTag: '[sigma-auth]',
  })
  const { accept, reset } = auth

  const becomeReady = useCallback(async (sid: string, result: MintResult) => {
    hostStorage('session').setItem(SID_KEY, sid)
    // Ready only once the ceiling is in (bounded): a first question asked earlier would go out without
    // the write-back schema and its actions would be judged against the deny-all default.
    await refreshCeilingWithin(result.token, CEILING_WAIT_MS)
    setFlowLoading(false)
    setFlowError(null)
    accept(result.token, result.expiresIn)
  }, [accept])

  useEffect(() => {
    if (!oauth) return
    const stored = hostStorage('session').getItem(SID_KEY)
    if (!stored) {
      reset(SIGN_IN_COPY)
      return
    }
    let cancelled = false
    setFlowLoading(true)
    void establish(stored).then((next) => {
      if (cancelled) return
      // becomeReady clears loading once the ceiling is in, so the sign-in prompt never flashes.
      if (next.status === 'done') void becomeReady(stored, next.result)
      else {
        setFlowLoading(false)
        hostStorage('session').removeItem(SID_KEY)
        reset(SIGN_IN_COPY)
      }
    })
    return () => { cancelled = true }
  }, [oauth, becomeReady, reset])

  const onRetry = useCallback(() => {
    stopPoll.current?.()
    // Must run synchronously inside the click so the popup is not blocked.
    const popup = window.open('about:blank', 'agents-embed-sigma-oauth', 'width=600,height=700')
    if (!popup) {
      setFlowError('The sign-in popup was blocked. Allow popups for this site and try again.')
      return
    }
    // Do not null popup.opener: a sandboxed plugin iframe can then no longer navigate the popup, which stays
    // blank, and the broker's completion page posts its one-time code back to this window.
    setFlowLoading(true)
    setFlowError(null)
    const fail = (message: string) => {
      popup.close()
      setFlowLoading(false)
      setFlowError(message)
    }
    void (async () => {
      const secret = newSecret()
      let ticket: string
      try {
        // Sigma's SDK exposes no user identity, so there is no sigmaUser hint to send.
        const res = await postJson('/oauth/init', { handle: await handleFor(secret) })
        if (!res.ok) return fail('Could not start sign-in. Try again in a moment.')
        ticket = ((await res.json()) as { ticket: string }).ticket
      } catch {
        return fail('Could not reach the sign-in service.')
      }
      popup.location.href = `/oauth/start?ticket=${encodeURIComponent(ticket)}`
      stopPoll.current = pollOAuthPopup({
        popup,
        establish: (code) => establish(secret, code),
        onDone: (result) => becomeReady(secret, result),
        onExpired: () => fail('Sign-in expired. Try again.'),
        pollMs: POLL_MS,
        timeoutMs: POLL_TIMEOUT_MS,
      })
    })()
  }, [becomeReady])

  useEffect(() => () => stopPoll.current?.(), [])

  if (!oauth) {
    // '' is the direct-mode credential: ready, with nothing to send.
    return {
      token: auth.token || null,
      ready: auth.token !== null,
      loading: auth.loading,
      error: auth.error,
      ...(auth.error ? { onRetry: auth.retry } : {}),
    }
  }
  const token = auth.token
  return {
    token,
    ready: token !== null && !flowError,
    loading: flowLoading,
    error: flowError ?? auth.error,
    onRetry,
  }
}
