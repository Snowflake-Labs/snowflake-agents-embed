// Mints an edge session for the mode the edge reports (/session/info):
//   external-oauth   the component asks the scoped app for a ServiceNow-signed JWT; /session/jwt seals it.
//   snowflake-oauth  a popup signs the user in to Snowflake; /session/oauth seals the broker sid.
//   service modes    /session/service mints an origin-bound session.
// Every mint names the parent instance, which the edge checks against ALLOWED_ORIGIN.
import { useCallback, useEffect, useRef, useState } from 'react'
import { hostStorage } from '@snowflake-agents-embed/chat-core/host/storage'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { pollOAuthPopup } from '@snowflake-agents-embed/chat-core/host/oauthPopup'
import { refreshAdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { BridgeRejection, getBridge } from './bridge.js'
import { setServiceNowOnUnauthorized } from './hostAdapter.js'
import { pageParams } from './params.js'
import { getEdgeInfo, type EdgeAuthMode } from './state.js'
import { getCurrentUserName } from '../servicenow/context.js'
import { WRITEBACK_KINDS } from '../servicenow/actions.js'

export const SID_KEY = 'agents-embed-servicenow-oauth-sid'
export const POLL_MS = 1500
export const POLL_TIMEOUT_MS = 10 * 60 * 1000

export interface ServiceNowAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry?: () => void
}

export type SignInFailure = 'bridge-timeout' | 'instance' | 'origin' | 'token' | 'mode' | 'server' | 'http' | 'sid-gone'

/** A sign-in failure with the step that failed, so the user (and admin) sees which fix applies. */
export class SignInError extends Error {
  constructor(readonly kind: SignInFailure, message: string, readonly status?: number) {
    super(message)
    this.name = 'SignInError'
  }
}

const SIGN_IN_COPY = 'Sign in to Snowflake to chat from ServiceNow.'
const CONNECT_COPY = 'Could not connect to the agent service. Try again in a moment.'

function httpFailure(status: number): SignInError {
  if (status === 403) return new SignInError('origin', 'origin', status)
  if (status === 401) return new SignInError('token', 'token', status)
  if (status === 409) return new SignInError('mode', 'mode', status)
  if (status >= 500) return new SignInError('server', 'server', status)
  return new SignInError('http', 'http', status)
}

/** User-facing copy per failure; the HTTP status is appended so an admin can match it to the troubleshooting guide. */
export function classifySignInError(err: unknown, mode: EdgeAuthMode): string {
  if (!(err instanceof SignInError)) return mode === 'snowflake-oauth' ? SIGN_IN_COPY : CONNECT_COPY
  const code = err.status ? ` (HTTP ${err.status})` : ''
  switch (err.kind) {
    case 'bridge-timeout':
      return 'ServiceNow did not answer the sign-in request. Reload the page and try again.'
    case 'instance':
      return `ServiceNow could not create a sign-in token: ${err.message.replace(/\.$/, '')}. Ask your admin to check the Snowflake Agents JWT provider and the user role.`
    case 'origin':
      return `The agent service refused this instance${code}. Ask your admin to add this instance to the edge ALLOWED_ORIGIN.`
    case 'token':
      return mode === 'external-oauth'
        ? `Snowflake did not accept your ServiceNow sign-in${code}. Check that your ServiceNow user maps to a Snowflake user, then try again.`
        : `The agent service did not accept this page's credentials${code}. Ask your admin to check the edge configuration.`
    case 'mode':
      return `The agent service is not set up for this sign-in method${code}. Ask your admin to check SERVICENOW_AUTH_MODE.`
    case 'server':
      return `The agent service is unavailable${code}. Try again in a moment.`
    case 'sid-gone':
      return SIGN_IN_COPY
    default:
      return `${mode === 'snowflake-oauth' ? SIGN_IN_COPY : CONNECT_COPY}${code}`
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

/** Refresh when ~80% of the session's life has passed: useTokenRefresh waits `expiresIn - 60` s. */
export function refreshWindow(expiresIn: number): number {
  return Math.floor(expiresIn * 0.8) + 60
}

async function readSession(res: Response): Promise<{ session: string; expiresIn?: number }> {
  if (!res.ok) throw httpFailure(res.status)
  return (await res.json()) as { session: string; expiresIn?: number }
}

const parentOrigin = () => pageParams.parentOrigin ?? ''

export async function mintJwtSession(): Promise<MintResult> {
  let reply: { jwt?: string; expiresIn?: number } | null
  try {
    reply = await getBridge().request<{ jwt?: string; expiresIn?: number }>({ type: 'getJwt' })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new SignInError(e instanceof BridgeRejection ? 'instance' : 'bridge-timeout', msg)
  }
  const jwt = reply?.jwt
  if (!jwt) throw new SignInError('instance', 'ServiceNow returned no token.')
  const expiresIn = typeof reply?.expiresIn === 'number' && reply.expiresIn > 0 ? reply.expiresIn : 300
  const body = await readSession(await postJson('/session/jwt', { token: jwt, parentOrigin: parentOrigin() }))
  const ttl = Math.min(body.expiresIn ?? expiresIn, expiresIn)
  return { token: body.session, expiresIn: refreshWindow(ttl) }
}

export async function mintServiceSession(): Promise<MintResult> {
  const body = await readSession(await postJson('/session/service', { parentOrigin: parentOrigin() }))
  return { token: body.session, expiresIn: body.expiresIn }
}

type Established = { status: 'done'; result: MintResult } | { status: 'pending' | 'dead' }

/**
 * Trade a signed-in sid for an edge session (the edge polls the broker itself). A new sign-in also
 * sends the completion code the popup posted; a stored sid needs none.
 */
export async function establish(sid: string, code?: string): Promise<Established> {
  let res: Response
  try {
    res = await postJson('/session/oauth', code ? { sid, code, parentOrigin: parentOrigin() } : { sid, parentOrigin: parentOrigin() })
  } catch {
    return { status: 'pending' }
  }
  if (res.ok) {
    const body = (await res.json()) as { session: string; expiresIn?: number }
    return { status: 'done', result: { token: body.session, expiresIn: body.expiresIn } }
  }
  return res.status === 409 ? { status: 'pending' } : { status: 'dead' }
}

/** 401 remint in snowflake-oauth: refresh the broker's token, then reseal the sid. */
export async function remintSid(): Promise<MintResult> {
  const store = hostStorage('session')
  const sid = store.getItem(SID_KEY)
  if (!sid) throw new SignInError('sid-gone', 'no stored sid')
  const res = await postJson('/oauth/refresh', { sid })
  if (res.status >= 400 && res.status < 500) {
    store.removeItem(SID_KEY)
    throw new SignInError('sid-gone', `refresh rejected (${res.status})`)
  }
  if (!res.ok) throw httpFailure(res.status)
  const next = await establish(sid)
  if (next.status === 'done') return next.result
  store.removeItem(SID_KEY)
  throw new SignInError('sid-gone', 'session refused')
}

export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function handleFor(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

const withCeiling = (result: MintResult): MintResult => {
  void refreshAdminCeiling({ token: result.token, knownKinds: WRITEBACK_KINDS }).catch(() => {})
  return result
}

export function useServiceNowAuth(): ServiceNowAuthState {
  const mode = getEdgeInfo().mode
  const popupMode = mode === 'snowflake-oauth'
  const [flowLoading, setFlowLoading] = useState(false)
  const [flowError, setFlowError] = useState<string | null>(null)
  const stopPoll = useRef<(() => void) | undefined>(undefined)

  const mint = useCallback(async (): Promise<MintResult> => {
    if (popupMode) return withCeiling(await remintSid())
    return withCeiling(await (mode === 'external-oauth' ? mintJwtSession() : mintServiceSession()))
  }, [mode, popupMode])

  const auth = useTokenRefresh({
    mint,
    classifyError: (err) => classifySignInError(err, mode),
    isRetryable: (err) => !(err instanceof SignInError && (err.kind === 'mode' || err.kind === 'origin' || err.kind === 'sid-gone')),
    setOnUnauthorized: setServiceNowOnUnauthorized,
    autoStart: !popupMode,
    scheduleRefresh: !popupMode,
    logTag: '[servicenow-auth]',
  })
  const { accept, reset } = auth

  const becomeReady = useCallback((sid: string, result: MintResult) => {
    hostStorage('session').setItem(SID_KEY, sid)
    setFlowLoading(false)
    setFlowError(null)
    accept(withCeiling(result).token, result.expiresIn)
  }, [accept])

  // snowflake-oauth: resume a stored sid, else wait for the user to click sign in.
  useEffect(() => {
    if (!popupMode) return
    const stored = hostStorage('session').getItem(SID_KEY)
    if (!stored) {
      reset(SIGN_IN_COPY)
      return
    }
    let cancelled = false
    setFlowLoading(true)
    void establish(stored).then((next) => {
      if (cancelled) return
      if (next.status === 'done') becomeReady(stored, next.result)
      else {
        setFlowLoading(false)
        hostStorage('session').removeItem(SID_KEY)
        reset(SIGN_IN_COPY)
      }
    })
    return () => { cancelled = true }
  }, [popupMode, becomeReady, reset])

  const signIn = useCallback(() => {
    stopPoll.current?.()
    // Must run synchronously inside the click so the popup is not blocked.
    const popup = window.open('about:blank', 'agents-embed-servicenow-oauth', 'width=600,height=700')
    if (!popup) {
      setFlowError('The sign-in popup was blocked. Allow popups for this site and try again.')
      return
    }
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
        const res = await postJson('/oauth/init', { handle: await handleFor(secret) })
        if (!res.ok) return fail('Could not start sign-in. Try again in a moment.')
        ticket = ((await res.json()) as { ticket: string }).ticket
      } catch {
        return fail('Could not reach the sign-in service.')
      }
      // The popup keeps its opener: the broker's completion page posts its one-time code back here.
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

  if (!popupMode) {
    return {
      token: auth.token,
      ready: !!auth.token,
      loading: auth.loading,
      error: auth.error,
      currentUserName: getCurrentUserName(),
      onRetry: auth.retry,
    }
  }
  return {
    token: auth.token,
    ready: !!auth.token && !flowError,
    loading: flowLoading,
    error: flowError ?? auth.error,
    currentUserName: getCurrentUserName(),
    onRetry: signIn,
  }
}
