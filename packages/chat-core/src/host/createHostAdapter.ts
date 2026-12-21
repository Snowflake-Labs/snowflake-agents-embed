// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { HostAdapter } from './hostAdapter.js'

export interface HostAdapterOptions {
  platform: string
  productName: string
  dictationBlocked?: boolean
  /** Defaults to same-origin (''). Read on every call, so it may depend on build-time env. */
  baseUrl?: () => string
  /** Header that carries the session value installed via `setSession` (e.g. `X-Edge-Session`). */
  sessionHeader: string
  /**
   * Credential headers derived from the caller's token. Evaluated per call. Omit for hosts whose
   * browser never holds a Snowflake credential (the edge attaches it).
   */
  authHeaders?: (token: string | undefined) => Record<string, string>
  renderMessageExtension?: HostAdapter['renderMessageExtension']
}

export interface HostAdapterHandle {
  adapter: HostAdapter
  /** Installed by the host's auth hook once it has a session; null/undefined clears it. */
  setSession(session: string | null | undefined): void
  /** Installed by the host's auth hook so a mid-turn 401 can re-mint without an import cycle. */
  setOnUnauthorized(fn: (() => Promise<string | null>) | undefined): void
}

/**
 * Builds the HostAdapter every host needs: JSON headers + session header + optional credential
 * headers, an https-only `openExternalUrl`, fire-and-forget `/api/telemetry`, and a late-bound
 * `onUnauthorized`. A host supplies only its identity and header policy.
 */
export function createHostAdapter(opts: HostAdapterOptions): HostAdapterHandle {
  let session: string | null | undefined
  let unauthorizedHandler: (() => Promise<string | null>) | undefined
  const baseUrl = opts.baseUrl ?? (() => '')

  const adapter: HostAdapter = {
    platform: opts.platform,
    productName: opts.productName,
    ...(opts.dictationBlocked ? { dictationBlocked: true } : {}),
    baseUrl,
    headers: (token, extra) => ({
      'Content-Type': 'application/json',
      ...(opts.authHeaders?.(token) ?? {}),
      ...(session ? { [opts.sessionHeader]: session } : {}),
      ...extra,
    }),
    onUnauthorized: () => unauthorizedHandler?.() ?? Promise.resolve(null),
    openExternalUrl: (url) => {
      if (!url.startsWith('https://')) return
      window.open(url, '_blank', 'noopener,noreferrer')
    },
    // Fire-and-forget: a failed telemetry POST must never surface to the user or affect the
    // turn it describes, so its promise is intentionally left unawaited and unchecked.
    telemetry: (token, event, fields) => {
      fetch(`${baseUrl()}/api/telemetry`, {
        method: 'POST',
        headers: adapter.headers(token),
        body: JSON.stringify({ event, fields }),
      }).catch(() => {})
    },
    ...(opts.renderMessageExtension ? { renderMessageExtension: opts.renderMessageExtension } : {}),
  }

  return {
    adapter,
    setSession: (next) => { session = next },
    setOnUnauthorized: (fn) => { unauthorizedHandler = fn },
  }
}
