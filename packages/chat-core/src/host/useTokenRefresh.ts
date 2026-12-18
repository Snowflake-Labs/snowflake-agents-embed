// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react'

const REFRESH_LEAD_S = 60
const MIN_REFRESH_S = 30
const DEFAULT_EXPIRES_S = 3600
const REFRESH_RETRY_MS = [1000, 2000, 4000]

/** Normalize a minted credential's expiresIn so a tiny or missing value cannot hot-loop. */
export function refreshDelayMs(expiresIn: unknown): number {
  const n = Number(expiresIn)
  const lifetime = Number.isFinite(n) && n > REFRESH_LEAD_S ? n : DEFAULT_EXPIRES_S
  return Math.max(lifetime - REFRESH_LEAD_S, MIN_REFRESH_S) * 1000
}

function jitter(ms: number): number {
  return Math.round(ms * (0.8 + Math.random() * 0.4))
}

export interface MintResult {
  token: string
  expiresIn?: unknown
}

export interface UseTokenRefreshOptions {
  /** Acquire a fresh credential from the host. Throw on failure. */
  mint: () => Promise<MintResult>
  /** Plain-language copy for a terminal failure. */
  classifyError: (err: unknown) => string
  /** False for failures a retry cannot fix (e.g. host SSO refused). Default: all retryable. */
  isRetryable?: (err: unknown) => boolean
  /** The host adapter's late-bound onUnauthorized setter; armed while mounted. */
  setOnUnauthorized: (fn: (() => Promise<string | null>) | undefined) => void
  /** Mint on mount. False when the first credential arrives out-of-band via `accept`. Default true. */
  autoStart?: boolean
  /** Re-mint `expiresIn` - 60s after each mint. Default true. */
  scheduleRefresh?: boolean
  logTag?: string
}

export interface TokenRefreshState {
  token: string | null
  error: string | null
  loading: boolean
  /** Deduped mint; what onUnauthorized calls. Resolves to the held token while retries are pending. */
  refresh: () => Promise<string | null>
  /** User-initiated retry from the terminal error state. */
  retry: () => void
  /** Install a credential obtained outside `mint` (e.g. an interactive sign-in). */
  accept: (token: string, expiresIn?: unknown) => void
  /** Drop the credential and show `error` (null for none). */
  reset: (error: string | null) => void
}

/**
 * The host-neutral half of host auth: one in-flight mint shared by concurrent 401s (they would
 * otherwise trip the edge limiter), a refresh scheduled ahead of expiry, jittered retries while a
 * still-valid credential is held, and the HostAdapter.onUnauthorized wiring. The host supplies
 * only `mint` (how to get a credential) and the error copy.
 */
export function useTokenRefresh(opts: UseTokenRefreshOptions): TokenRefreshState {
  const autoStart = opts.autoStart ?? true
  const [state, setState] = useState<{ token: string | null; error: string | null; loading: boolean }>(
    { token: null, error: null, loading: autoStart },
  )
  const optsRef = useRef(opts)
  optsRef.current = opts
  const tokenRef = useRef<string | null>(null)
  tokenRef.current = state.token
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelled = useRef(false)
  const attempts = useRef(0)
  const inFlight = useRef<Promise<string | null> | null>(null)
  const refreshRef = useRef<() => Promise<string | null>>(async () => null)

  const schedule = useCallback((delayMs: number) => {
    clearTimeout(timer.current)
    if (cancelled.current) return
    timer.current = setTimeout(() => { void refreshRef.current() }, delayMs)
  }, [])

  const accept = useCallback((token: string, expiresIn?: unknown) => {
    if (cancelled.current) return
    attempts.current = 0
    tokenRef.current = token
    setState({ token, error: null, loading: false })
    if (optsRef.current.scheduleRefresh ?? true) schedule(refreshDelayMs(expiresIn))
    else clearTimeout(timer.current)
  }, [schedule])

  const reset = useCallback((error: string | null) => {
    clearTimeout(timer.current)
    tokenRef.current = null
    setState({ token: null, error, loading: false })
  }, [])

  const mintOnce = useCallback(async (): Promise<string | null> => {
    const o = optsRef.current
    try {
      const { token, expiresIn } = await o.mint()
      if (cancelled.current) return null
      accept(token, expiresIn)
      return token
    } catch (err: unknown) {
      if (cancelled.current) return null
      const retryable = o.isRetryable?.(err) ?? true
      const held = tokenRef.current
      if (retryable && held && attempts.current < REFRESH_RETRY_MS.length) {
        const delay = jitter(REFRESH_RETRY_MS[attempts.current])
        attempts.current += 1
        schedule(delay)
        return held
      }
      console.warn(`${o.logTag ?? '[auth]'} credential refresh failed: ${err instanceof Error ? err.message : String(err)}`)
      reset(o.classifyError(err))
      return null
    }
  }, [accept, reset, schedule])

  const refresh = useCallback((): Promise<string | null> => {
    if (!inFlight.current) {
      inFlight.current = mintOnce().finally(() => { inFlight.current = null })
    }
    return inFlight.current
  }, [mintOnce])
  refreshRef.current = refresh

  useEffect(() => {
    cancelled.current = false
    const { setOnUnauthorized } = optsRef.current
    setOnUnauthorized(() => refreshRef.current())
    if (autoStart) void refreshRef.current()
    return () => {
      cancelled.current = true
      clearTimeout(timer.current)
      setOnUnauthorized(undefined)
    }
  }, [autoStart])

  const retry = useCallback(() => {
    cancelled.current = false
    attempts.current = 0
    setState((s) => ({ ...s, loading: true, error: null }))
    void refresh()
  }, [refresh])

  return { ...state, refresh, retry, accept, reset }
}
