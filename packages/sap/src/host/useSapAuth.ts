// Mints an edge session for the mode the edge reports (/session/info):
//   external-oauth   the SAP-side bridge asks ICF /sap/bc/zsfagents/jwt for an ABAP-signed JWT; /session/jwt verifies
//                    it, maps the SAP user to a Snowflake user and seals the token the edge issues for it.
//   service modes    /session/service mints an origin-bound session.
// Every mint names the parent SAP origin, which the edge checks against ALLOWED_ORIGIN.
import { useCallback } from 'react'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { refreshAdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { BridgeRejection, getBridge } from './bridge.js'
import { setSapOnUnauthorized } from './hostAdapter.js'
import { pageParams } from './params.js'
import { getEdgeInfo, type EdgeAuthMode } from './state.js'
import { getCurrentUserName } from '../sap/context.js'
import { WRITEBACK_KINDS } from '../sap/actions.js'

export interface SapAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry?: () => void
}

export type SignInFailure = 'bridge-timeout' | 'sap' | 'origin' | 'unmapped' | 'token' | 'mode' | 'server' | 'http'

/** A sign-in failure with the step that failed, so the user (and admin) sees which fix applies. */
export class SignInError extends Error {
  constructor(readonly kind: SignInFailure, message: string, readonly status?: number) {
    super(message)
    this.name = 'SignInError'
  }
}

const CONNECT_COPY = 'Could not connect to the agent service. Try again in a moment.'

function httpFailure(status: number, reason?: unknown): SignInError {
  if (status === 403) return new SignInError(reason === 'unmapped' ? 'unmapped' : 'origin', reason === 'unmapped' ? 'unmapped' : 'origin', status)
  if (status === 401) return new SignInError('token', 'token', status)
  if (status === 409) return new SignInError('mode', 'mode', status)
  if (status >= 500) return new SignInError('server', 'server', status)
  return new SignInError('http', 'http', status)
}

/** User-facing copy per failure; the HTTP status is appended so an admin can match it to the troubleshooting guide. */
export function classifySignInError(err: unknown, mode: EdgeAuthMode): string {
  if (!(err instanceof SignInError)) return CONNECT_COPY
  const code = err.status ? ` (HTTP ${err.status})` : ''
  switch (err.kind) {
    case 'bridge-timeout':
      return 'SAP did not answer the sign-in request. Reload the page and try again.'
    case 'sap':
      return `SAP could not create a sign-in token: ${err.message.replace(/\.$/, '')}. Ask your admin to check the Snowflake Agents ICF service, its signing key and your role.`
    case 'origin':
      return `The agent service refused this SAP system${code}. Ask your admin to add its origin to the edge ALLOWED_ORIGIN.`
    case 'unmapped':
      return `Your SAP user is not mapped to a Snowflake user${code}. Ask your admin to add it to SAP_USER_MAP.`
    case 'token':
      return mode === 'external-oauth'
        ? `The agent service did not accept your SAP sign-in${code}. Reload the page and try again.`
        : `The agent service did not accept this page's credentials${code}. Ask your admin to check the edge configuration.`
    case 'mode':
      return `The agent service is not set up for this sign-in method${code}. Ask your admin to check SAP_AUTH_MODE.`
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

/** Refresh when ~80% of the session's life has passed: useTokenRefresh waits `expiresIn - 60` s. */
export function refreshWindow(expiresIn: number): number {
  return Math.floor(expiresIn * 0.8) + 60
}

async function readSession(res: Response): Promise<{ session: string; expiresIn?: number }> {
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { reason?: unknown } | null
    throw httpFailure(res.status, body?.reason)
  }
  return (await res.json()) as { session: string; expiresIn?: number }
}

const parentOrigin = () => pageParams.parentOrigin ?? ''

export async function mintJwtSession(): Promise<MintResult> {
  let reply: { jwt?: string } | null
  try {
    reply = await getBridge().request<{ jwt?: string }>({ type: 'getJwt' })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new SignInError(e instanceof BridgeRejection ? 'sap' : 'bridge-timeout', msg)
  }
  const jwt = reply?.jwt
  if (!jwt) throw new SignInError('sap', 'SAP returned no token.')
  const body = await readSession(await postJson('/session/jwt', { token: jwt, parentOrigin: parentOrigin() }))
  // The ABAP token is single use and only vouches for the mint; the edge session has its own (longer) life.
  return { token: body.session, expiresIn: refreshWindow(body.expiresIn ?? 600) }
}

export async function mintServiceSession(): Promise<MintResult> {
  const body = await readSession(await postJson('/session/service', { parentOrigin: parentOrigin() }))
  return { token: body.session, expiresIn: body.expiresIn }
}

const withCeiling = (result: MintResult): MintResult => {
  void refreshAdminCeiling({ token: result.token, knownKinds: WRITEBACK_KINDS }).catch(() => {})
  return result
}

export function useSapAuth(): SapAuthState {
  const mode = getEdgeInfo().mode
  const mint = useCallback(
    async (): Promise<MintResult> => withCeiling(await (mode === 'external-oauth' ? mintJwtSession() : mintServiceSession())),
    [mode],
  )
  const auth = useTokenRefresh({
    mint,
    classifyError: (err) => classifySignInError(err, mode),
    isRetryable: (err) => !(err instanceof SignInError && (err.kind === 'mode' || err.kind === 'origin' || err.kind === 'unmapped')),
    setOnUnauthorized: setSapOnUnauthorized,
    autoStart: true,
    scheduleRefresh: true,
    logTag: '[sap-auth]',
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
