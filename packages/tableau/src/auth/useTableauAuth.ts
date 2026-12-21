import { useCallback, useEffect, useRef, useState } from 'react'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { pollOAuthPopup } from '@snowflake-agents-embed/chat-core/host/oauthPopup'
import { refreshAdminCeiling } from '../tableau/adminCeiling.js'
import { isTableauDirectMode, setTableauDirectMode, setTableauOnUnauthorized } from '../host/hostAdapter.js'
import { getCurrentUserName } from '../tableau/context.js'

const SID_KEY = 'agents-embed-tableau-oauth-sid'
const POLL_MS = 1500

export interface TableauAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry?: () => void
}

function isOAuthMode(mode: string): boolean {
  return mode === 'snowflake-oauth' || mode === 'external-oauth'
}

function authMode(): string {
  return (import.meta.env.VITE_TABLEAU_AUTH_MODE as string | undefined) ?? 'pat'
}

const POLL_TIMEOUT_MS = 10 * 60 * 1000
const SIGN_IN_COPY = 'Sign in to Snowflake to chat from this dashboard.'
const CONNECT_COPY = 'Could not connect to the agent service. Try again in a moment.'

/** The broker no longer knows the sid; only an interactive sign-in can recover. */
class SidGoneError extends Error {}

type Established = { status: 'done'; result: MintResult } | { status: 'pending' | 'dead' }

/**
 * Trade a signed-in sid for an edge session (the edge polls the broker itself). A 404 means no
 * edge is in front, so fall back to direct mode and use the sid as the credential. A new sign-in
 * also sends the completion code the popup posted; a stored sid needs none.
 */
async function establish(sid: string, code?: string): Promise<Established> {
  const body = code ? { sid, code } : { sid }
  if (!isTableauDirectMode()) {
    let res: Response
    try {
      res = await postJson('/session/oauth', body)
    } catch {
      return { status: 'pending' }
    }
    if (res.ok) {
      const body = (await res.json()) as { session: string; expiresIn?: number }
      return { status: 'done', result: { token: body.session, expiresIn: body.expiresIn } }
    }
    if (res.status === 410 || res.status === 400) return { status: 'dead' }
    if (res.status !== 404) return { status: 'pending' }
    setTableauDirectMode(true)
  }
  const status = await pollSid(body)
  return status === 'done' ? { status, result: { token: sid } } : { status }
}

async function remintSid(): Promise<MintResult> {
  const sid = sessionStorage.getItem(SID_KEY)
  if (!sid) throw new SidGoneError('no stored sid')
  const res = await postJson('/oauth/refresh', { sid })
  if (res.status >= 400 && res.status < 500) {
    sessionStorage.removeItem(SID_KEY)
    throw new SidGoneError(`refresh rejected (${res.status})`)
  }
  if (!res.ok) throw new Error(`refresh failed (${res.status})`)
  const next = await establish(sid)
  if (next.status === 'done') return next.result
  if (next.status === 'dead') {
    sessionStorage.removeItem(SID_KEY)
    throw new SidGoneError('session refused')
  }
  throw new Error('session pending')
}

/** Service modes: the edge mints an origin-bound session; with no edge the server needs none. */
async function mintServiceSession(): Promise<MintResult> {
  if (isTableauDirectMode()) return { token: '' }
  const res = await postJson('/session/service', {})
  if (res.status === 404) {
    setTableauDirectMode(true)
    return { token: '' }
  }
  if (!res.ok) throw new Error(`session failed (${res.status})`)
  const body = (await res.json()) as { session: string; expiresIn?: number }
  return { token: body.session, expiresIn: body.expiresIn }
}

function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function handleFor(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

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
    const body = await res.json() as { done?: boolean }
    return body.done ? 'done' : 'pending'
  } catch {
    return 'pending'
  }
}

export function useTableauAuth(): TableauAuthState {
  const mode = authMode()
  const oauth = isOAuthMode(mode)
  const [flowLoading, setFlowLoading] = useState(false)
  const [flowError, setFlowError] = useState<string | null>(null)
  const [userName, setUserName] = useState<string | undefined>(getCurrentUserName())
  const stopPoll = useRef<(() => void) | undefined>(undefined)
  // OAuth: the sid arrives out-of-band (stored sid or the sign-in popup) and the shared hook owns
  // the deduped 401 remint through /oauth/refresh. Service modes mint on mount and ahead of expiry.
  const auth = useTokenRefresh({
    mint: oauth ? remintSid : mintServiceSession,
    classifyError: () => (oauth ? SIGN_IN_COPY : CONNECT_COPY),
    isRetryable: (err) => !(err instanceof SidGoneError),
    setOnUnauthorized: setTableauOnUnauthorized,
    autoStart: !oauth,
    scheduleRefresh: !oauth,
    logTag: '[tableau-auth]',
  })
  const { accept, reset } = auth

  useEffect(() => {
    setUserName(getCurrentUserName())
  }, [])

  const becomeReady = useCallback((sid: string, result: MintResult) => {
    sessionStorage.setItem(SID_KEY, sid)
    void refreshAdminCeiling(result.token).catch(() => {})
    setFlowLoading(false)
    setFlowError(null)
    accept(result.token, result.expiresIn)
  }, [accept])

  useEffect(() => {
    if (!oauth) return
    const stored = sessionStorage.getItem(SID_KEY)
    if (!stored) {
      reset(SIGN_IN_COPY)
      return
    }
    let cancelled = false
    setFlowLoading(true)
    void establish(stored).then((next) => {
      if (cancelled) return
      setFlowLoading(false)
      if (next.status === 'done') becomeReady(stored, next.result)
      else {
        sessionStorage.removeItem(SID_KEY)
        reset(SIGN_IN_COPY)
      }
    })
    return () => { cancelled = true }
  }, [oauth, becomeReady, reset])

  const onRetry = useCallback(() => {
    stopPoll.current?.()
    const popup = window.open('about:blank', 'agents-embed-tableau-oauth', 'width=600,height=700')
    if (!popup) {
      setFlowError('The sign-in popup was blocked. Allow popups for this site and try again.')
      return
    }
    // Keep popup.opener: the broker's completion page posts its one-time code back to this window.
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
        const res = await postJson('/oauth/init', { handle: await handleFor(secret), tableauUser: getCurrentUserName() })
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

  const userField = userName ? { currentUserName: userName } : {}
  if (!oauth) {
    // '' is the direct-mode credential: ready, with nothing to send.
    return {
      token: auth.token || null,
      ready: auth.token !== null,
      loading: auth.loading,
      error: auth.error,
      ...userField,
      ...(auth.error ? { onRetry: auth.retry } : {}),
    }
  }
  const token = auth.token
  return {
    token,
    ready: token !== null && !flowError,
    loading: flowLoading,
    error: flowError ?? auth.error,
    ...userField,
    onRetry,
  }
}
