import { useCallback, useEffect, useRef, useState } from 'react'
import { useTokenRefresh } from '@snowflake-agents-embed/chat-core/host/useTokenRefresh'
import { setSlackOnUnauthorized } from '../host/hostAdapter.js'
import {
  redeemCode, refreshSession, SessionGoneError, startSignIn, storedSession, storeSession, takeCodeFromHash,
  type RefreshedSession,
} from './session.js'

export const SIGN_IN_COPY = 'Sign in with Slack to chat with your Snowflake agents.'

export interface SlackAuthState {
  token: string | null
  ready: boolean
  loading: boolean
  error: string | null
  currentUserName?: string
  onRetry: () => void
}

// The code is single-use, so a second effect run (StrictMode) must share the first redemption.
let redeeming: Promise<RefreshedSession> | null = null

export function useSlackAuth(): SlackAuthState {
  const [userName, setUserName] = useState<string | undefined>(undefined)
  const userNameRef = useRef(setUserName)
  const auth = useTokenRefresh({
    mint: async () => {
      const current = storedSession()
      if (!current) throw new SessionGoneError('no session')
      try {
        const next = await refreshSession(current)
        storeSession(next.session)
        if (next.userName) userNameRef.current(next.userName)
        return { token: next.session, expiresIn: next.expiresIn }
      } catch (err) {
        if (err instanceof SessionGoneError) storeSession(null)
        throw err
      }
    },
    classifyError: (err) => (err instanceof SessionGoneError
      ? SIGN_IN_COPY
      : 'Could not connect to the agent service. Try again in a moment.'),
    isRetryable: (err) => !(err instanceof SessionGoneError),
    setOnUnauthorized: setSlackOnUnauthorized,
    autoStart: false,
    logTag: '[slack-auth]',
  })
  const { accept, refresh, reset } = auth

  useEffect(() => {
    const code = takeCodeFromHash()
    if (code) redeeming = redeemCode(code)
    if (redeeming) {
      let live = true
      const pending = redeeming
      pending.then(
        (next) => {
          if (redeeming === pending) redeeming = null
          if (!live) return
          storeSession(next.session)
          if (next.userName) setUserName(next.userName)
          accept(next.session, next.expiresIn)
        },
        () => {
          if (redeeming === pending) redeeming = null
          if (live) reset(SIGN_IN_COPY)
        },
      )
      return () => {
        live = false
      }
    }
    if (storedSession()) void refresh()
    else reset(SIGN_IN_COPY)
  }, [accept, refresh, reset])

  const onRetry = useCallback(() => {
    if (auth.error === SIGN_IN_COPY || !storedSession()) startSignIn()
    else auth.retry()
  }, [auth])

  return {
    token: auth.token,
    ready: auth.token !== null,
    loading: auth.loading,
    error: auth.error,
    ...(userName ? { currentUserName: userName } : {}),
    onRetry,
  }
}
