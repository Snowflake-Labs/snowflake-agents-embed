import { useCallback } from 'react'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { refreshAdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { BridgeRejection, getBridge } from './bridge.js'
import { setSalesforceOnUnauthorized } from './hostAdapter.js'
import { pageParams } from './params.js'
import { getCurrentUserName } from '../salesforce/context.js'
import { WRITEBACK_KINDS } from '../salesforce/actions.js'

export interface SalesforceAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry?: () => void
}

export function authMode(): string {
  return import.meta.env.VITE_SALESFORCE_AUTH_MODE || 'external-oauth'
}

export function isOAuthMode(mode: string): boolean {
  return mode === 'external-oauth'
}

const SIGN_IN_COPY = 'Could not sign in to Snowflake from Salesforce. Check that your user has a Federation Id and try again.'
const CONNECT_COPY = 'Could not connect to the agent service. Try again in a moment.'

export type SignInFailure = 'bridge-timeout' | 'apex' | 'origin' | 'token' | 'server' | 'http'

/** A sign-in failure with the step that failed, so the user (and admin) sees which fix applies. */
export class SignInError extends Error {
  constructor(readonly kind: SignInFailure, message: string, readonly status?: number) {
    super(message)
    this.name = 'SignInError'
  }
}

function httpFailure(status: number): SignInError {
  if (status === 403) return new SignInError('origin', 'origin', status)
  if (status === 401) return new SignInError('token', 'token', status)
  if (status >= 500) return new SignInError('server', 'server', status)
  return new SignInError('http', 'http', status)
}

/** User-facing copy per failure; the HTTP status is appended so an admin can match it to the troubleshooting guide. */
export function classifySignInError(err: unknown, oauth: boolean): string {
  if (!(err instanceof SignInError)) return oauth ? SIGN_IN_COPY : CONNECT_COPY
  const code = err.status ? ` (HTTP ${err.status})` : ''
  switch (err.kind) {
    case 'bridge-timeout':
      return 'Salesforce did not answer the sign-in request. Reload the page and try again.'
    case 'apex':
      return `Salesforce could not create a sign-in token: ${err.message.replace(/\.$/, '')}. Ask your admin to check the SnowflakeAgentsCert certificate and the Snowflake Agents User permission set.`
    case 'origin':
      return `The agent service refused this page${code}. Ask your admin to check that the edge ALLOWED_ORIGIN matches this Visualforce origin.`
    case 'token':
      return oauth
        ? `Snowflake did not accept your Salesforce sign-in${code}. Check that your user has a Federation Id that matches a Snowflake user, then try again.`
        : `The agent service did not accept this page's credentials${code}. Ask your admin to check the edge configuration.`
    case 'server':
      return `The agent service is unavailable${code}. Try again in a moment; if it persists, ask your admin to check the Snowflake service.`
    default:
      return `${oauth ? SIGN_IN_COPY : CONNECT_COPY}${code}`
  }
}

function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(`${pageParams.edgeBase}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
  })
}

/** Refresh when ~80% of the JWT's life has passed: useTokenRefresh waits `expiresIn - 60` s. */
export function refreshWindow(expiresIn: number): number {
  return Math.floor(expiresIn * 0.8) + 60
}

async function mintJwtSession(): Promise<MintResult> {
  let reply: { jwt: string; expiresIn: number }
  try {
    reply = await getBridge().request<{ jwt: string; expiresIn: number }>({ type: 'getJwt' })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new SignInError(e instanceof BridgeRejection ? 'apex' : 'bridge-timeout', msg)
  }
  const { jwt, expiresIn } = reply
  if (!jwt) throw new SignInError('apex', 'Salesforce returned no token.')
  const res = await postJson('/session/jwt', { jwt })
  if (!res.ok) throw httpFailure(res.status)
  const body = (await res.json()) as { session: string; expiresIn?: number }
  const ttl = Math.min(body.expiresIn ?? expiresIn, expiresIn)
  return { token: body.session, expiresIn: refreshWindow(ttl) }
}

async function mintServiceSession(): Promise<MintResult> {
  const res = await postJson('/session/service', {})
  if (!res.ok) throw httpFailure(res.status)
  const body = (await res.json()) as { session: string; expiresIn?: number }
  return { token: body.session, expiresIn: body.expiresIn }
}

export function useSalesforceAuth(): SalesforceAuthState {
  const oauth = isOAuthMode(authMode())
  const mint = useCallback(async (): Promise<MintResult> => {
    const result = await (oauth ? mintJwtSession() : mintServiceSession())
    void refreshAdminCeiling({ token: result.token, knownKinds: WRITEBACK_KINDS }).catch(() => {})
    return result
  }, [oauth])

  const auth = useTokenRefresh({
    mint,
    classifyError: (err) => classifySignInError(err, oauth),
    setOnUnauthorized: setSalesforceOnUnauthorized,
    autoStart: true,
    scheduleRefresh: true,
    logTag: '[salesforce-auth]',
  })

  return {
    token: auth.token,
    ready: !!auth.token,
    loading: auth.loading,
    error: auth.error,
    currentUserName: getCurrentUserName(),
    onRetry: auth.retry,
  }
}
