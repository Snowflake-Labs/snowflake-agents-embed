import { useCallback, useEffect, useRef, useState } from 'react'
import { refreshAdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { getConfig, type ProvidedSession } from '../config.js'
import { setPowerBiOnUnauthorized } from '../host/hostAdapter.js'
import { WRITEBACK_KINDS } from '../powerbi/settings.js'
import { getVisualState } from '../powerbi/visualState.js'

export interface PowerBiAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry?: () => void
}

// powerbi-visuals-api PrivilegeStatus
const STATUS_ALLOWED = 0
const STATUS_MESSAGES: Record<number, string> = {
  1: 'This visual was not granted the Azure AD authentication privilege.',
  2: 'Single sign-on is not supported where this report is shown (private org-store visuals, embedded reports and Teams cannot use it). Ask your admin for the shared-secret build.',
  3: 'Your Power BI admin has not enabled Azure AD authentication for custom visuals.',
}

const MIN_REFRESH_MS = 30_000

export function decodeJwtClaims(jwt: string): Record<string, unknown> {
  try {
    const part = jwt.split('.')[1] ?? ''
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const json = decodeURIComponent(
      atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=')).split('').map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
    )
    return JSON.parse(json)
  } catch {
    return {}
  }
}

async function acquireEntraToken(): Promise<string> {
  const svc = getVisualState().host?.acquireAADTokenService
  if (!svc) throw new Error('Azure AD authentication is not available in this host.')
  const status = await svc.acquireAADTokenstatus()
  if (status !== STATUS_ALLOWED) throw new Error(STATUS_MESSAGES[status] ?? 'Azure AD authentication is unavailable.')
  const res = await svc.acquireAADToken()
  const token = typeof res === 'string' ? res : res?.accessToken
  if (!token) throw new Error('Power BI returned no Azure AD token.')
  return token
}

export async function exchangeForEdgeSession(): Promise<ProvidedSession> {
  const entraToken = await acquireEntraToken()
  const res = await fetch(`${getConfig().edgeUrl}/token/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entraToken }),
  })
  if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'Sign-in was rejected. Your account may not be mapped to a Snowflake user.' : `Sign-in failed (${res.status}).`)
  const body = (await res.json()) as { edgeSession?: string; expiresIn?: number }
  if (!body.edgeSession) throw new Error('Sign-in returned no session.')
  const name = decodeJwtClaims(entraToken).name
  return { edgeSession: body.edgeSession, expiresIn: body.expiresIn ?? 3600, userName: typeof name === 'string' ? name : undefined }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function post<T>(path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(`${getConfig().edgeUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T }
}

/** Entra device-code sign-in through the edge: the page opens via launchUrl, the visual polls. */
export async function gatewaySession(onPrompt: (msg: string) => void, cancelled: () => boolean): Promise<ProvidedSession> {
  const start = await post<{ deviceCode?: string; userCode?: string; verificationUri?: string; expiresIn?: number; interval?: number }>('/session/start')
  const d = start.data
  if (start.status !== 200 || !d.deviceCode || !d.verificationUri) throw new Error(start.status === 404 ? 'Gateway sign-in is not enabled on this edge.' : `Sign-in could not start (${start.status}).`)
  const verify = d.verificationUri
  onPrompt(`Sign in: enter code ${d.userCode} at ${verify}. Waiting for you to finish…`)
  getVisualState().host?.launchUrl?.(verify)
  let interval = Math.max(2, d.interval ?? 5) * 1000
  const deadline = Date.now() + (d.expiresIn ?? 900) * 1000
  while (!cancelled() && Date.now() < deadline) {
    await sleep(interval)
    const r = await post<{ status?: string; edgeSession?: string; expiresIn?: number; slowDown?: boolean }>('/session/poll', { deviceCode: d.deviceCode })
    if (r.status === 200 && r.data.edgeSession) return { edgeSession: r.data.edgeSession, expiresIn: r.data.expiresIn ?? 3600 }
    if (r.status === 202) { if (r.data.slowDown) interval += 5000; continue }
    if (r.status === 403) throw new Error('Sign-in was declined, expired or your account has no access.')
    if (r.status !== 429) throw new Error(`Sign-in failed (${r.status}).`)
  }
  throw new Error('Sign-in timed out.')
}

export function usePowerBiAuth(): PowerBiAuthState {
  const shared = getConfig().authMode === 'shared-secret' && !getConfig().tokenProvider
  const [token, setToken] = useState<string | null>(null)
  const [ready, setReady] = useState(shared)
  const [loading, setLoading] = useState(!shared)
  const [error, setError] = useState<string | null>(null)
  const [userName, setUserName] = useState<string | undefined>()
  // Bumped on every effect run, so a retry stops the previous device-code poll loop.
  const generation = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)

  const sign = useCallback(async (): Promise<string | null> => {
    const run = generation.current
    const stale = () => generation.current !== run
    try {
      const { authMode, tokenProvider } = getConfig()
      const s = tokenProvider
        ? await tokenProvider()
        : authMode === 'gateway'
          ? await gatewaySession(
            (m) => {
              // The shell shows `error` only once `loading` clears; the prompt carries the code.
              setError(m)
              setLoading(false)
            },
            stale,
          )
          : await exchangeForEdgeSession()
      setToken(s.edgeSession)
      setUserName(s.userName)
      setReady(true)
      setError(null)
      clearTimeout(timer.current)
      // Gateway sign-in needs the user, so it expires rather than silently re-running.
      timer.current = setTimeout(
        () => {
          if (authMode === 'gateway' && !tokenProvider) {
            setReady(false)
            setToken(null)
            setError('Your sign-in expired. Sign in again.')
          } else void sign()
        },
        Math.max(MIN_REFRESH_MS, s.expiresIn * (authMode === 'gateway' ? 950 : 800)),
      )
      void refreshAdminCeiling({ token: s.edgeSession, knownKinds: WRITEBACK_KINDS }).catch(() => {})
      return s.edgeSession
    } catch (e) {
      if (stale()) return null
      setReady(false)
      setToken(null)
      setError(e instanceof Error ? e.message : String(e))
      return null
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (shared) {
      void refreshAdminCeiling({ knownKinds: WRITEBACK_KINDS }).catch(() => {})
      return
    }
    generation.current += 1
    setLoading(true)
    setPowerBiOnUnauthorized(sign)
    void sign()
    return () => {
      generation.current += 1
      clearTimeout(timer.current)
      setPowerBiOnUnauthorized(undefined)
    }
  }, [shared, sign, attempt])

  const onRetry = useCallback(() => setAttempt((n) => n + 1), [])
  return { token, ready, loading, error, currentUserName: userName, onRetry: shared ? undefined : onRetry }
}
