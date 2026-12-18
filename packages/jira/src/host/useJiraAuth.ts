import { useCallback } from 'react'
import { useTokenRefresh, type MintResult } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { refreshAdminCeiling } from '@snowflake-agents-embed/chat-core/writeback'
import { getForge } from './forge.js'
import { setJiraOnUnauthorized } from './hostAdapter.js'
import { applyHostConfig, fetchHostConfig, getCurrentUserName, getState } from '../jira/context.js'
import { WRITEBACK_KINDS } from '../jira/actions.js'

export interface JiraAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry?: () => void
}

export function authMode(): string {
  return import.meta.env.VITE_JIRA_AUTH_MODE || 'external-oauth'
}

/** A failed /session/forge mint: the edge's status and, for identity failures, its reason. */
export class SignInError extends Error {
  constructor(readonly status: number, readonly reason?: string) {
    super(`HTTP ${status}${reason ? ` ${reason}` : ''}`)
    this.name = 'SignInError'
  }
}

const GENERIC = 'Could not connect to the agent service. Try again in a moment.'

/** User-facing copy per failure; the HTTP status is appended so an admin can match it to the troubleshooting guide. */
export function classifySignInError(err: unknown): string {
  if (!(err instanceof SignInError)) return GENERIC
  const code = ` (HTTP ${err.status})`
  if (err.reason === 'email-hidden') {
    return `Your Jira email is hidden or not linked to a Snowflake user${code}. Make your email visible in your Atlassian profile, or ask your admin to map your account.`
  }
  if (err.status === 409) return `The customer portal is not enabled for the agent${code}. Ask your admin to turn it on.`
  if (err.status === 401) return `Jira did not confirm your sign-in${code}. Reload the page; if it persists, ask your admin to check the app installation.`
  if (err.status === 403) return `This Jira site is not allowed to use the agent${code}. Ask your admin to check the edge's allowed installations.`
  if (err.status >= 500) return `The agent service is unavailable${code}. Try again in a moment; if it persists, ask your admin to check the edge and the Snowflake service.`
  return `${GENERIC}${code}`
}

/** Refresh when ~80% of the session's life has passed: useTokenRefresh waits `expiresIn - 60` s. */
export function refreshWindow(expiresIn: number): number {
  return Math.floor(expiresIn * 0.8) + 60
}

export async function mintSession(): Promise<MintResult> {
  const portal = getState().surface === 'portal'
  const reply = await (await getForge()).invokeRemote('/session/forge', portal ? { surface: 'portal' } : undefined)
  const session = reply.body?.session
  const expiresIn = reply.body?.expiresIn
  if (reply.status !== 200 || typeof session !== 'string') {
    throw new SignInError(reply.status, typeof reply.body?.reason === 'string' ? reply.body.reason : undefined)
  }
  return { token: session, expiresIn: typeof expiresIn === 'number' ? refreshWindow(expiresIn) : undefined }
}

export function useJiraAuth(): JiraAuthState {
  const mint = useCallback(async (): Promise<MintResult> => {
    const result = await mintSession()
    // Before the chat gets the token: whether issue context may be sent, and the portal agent.
    applyHostConfig(await fetchHostConfig(result.token))
    void refreshAdminCeiling({ token: result.token, knownKinds: WRITEBACK_KINDS }).catch(() => {})
    return result
  }, [])

  const auth = useTokenRefresh({
    mint,
    classifyError: classifySignInError,
    setOnUnauthorized: setJiraOnUnauthorized,
    autoStart: true,
    scheduleRefresh: true,
    logTag: '[jira-auth]',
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
