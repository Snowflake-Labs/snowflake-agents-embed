// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The client half of the OAuth broker's popup sign-in (cortex-server auth/oauth-routes).
//
// The broker stages a finished sign-in and its callback page posts a one-time completion code to
// window.opener, pinned to its own origin (the edge, which also serves this app). The sign-in is
// usable only once the poll presents the app's secret sid and that code together, so a sign-in
// finished in a window this app did not open (a phished /oauth/start link) can never be redeemed.

/** The message type the broker's completion page posts. */
export const OAUTH_COMPLETE_MESSAGE = 'agents-embed-oauth-complete'

const CODE = /^[A-Za-z0-9_-]{32,128}$/

/**
 * Calls `onCode` with the completion code from `popup`. A message is accepted only from that
 * window (`event.source`) and from `origin` (default: this page's origin, where the popup's
 * /oauth/* pages are served). Returns the unsubscribe.
 */
export function listenForOAuthCode(
  popup: Window,
  onCode: (code: string) => void,
  origin: string = window.location.origin,
): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== popup) return
    const data = event.data as { type?: unknown; code?: unknown } | null
    if (!data || typeof data !== 'object' || data.type !== OAUTH_COMPLETE_MESSAGE) return
    if (typeof data.code !== 'string' || !CODE.test(data.code)) return
    onCode(data.code)
  }
  window.addEventListener('message', onMessage)
  return () => window.removeEventListener('message', onMessage)
}

export type OAuthEstablished<R> = { status: 'done'; result: R } | { status: 'pending' | 'dead' }

export interface OAuthPopupPollOptions<R> {
  /** The window this app opened and navigated to /oauth/start. */
  popup: Window
  /** One poll. `code` is undefined until the popup posts it; send it with the sid when present. */
  establish: (code: string | undefined) => Promise<OAuthEstablished<R>>
  onDone: (result: R) => void | Promise<void>
  /** The broker refused the sid, or the flow timed out. */
  onExpired: () => void
  pollMs: number
  timeoutMs: number
  /** Expected origin of the popup's message; defaults to this page's origin. */
  origin?: string
}

/**
 * Polls until the sign-in is done, refused or timed out, polling at once when the popup's code
 * arrives. Only the first code is kept. Returns a cancel function (idempotent).
 */
export function pollOAuthPopup<R>(opts: OAuthPopupPollOptions<R>): () => void {
  let code: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let over = false
  const deadline = Date.now() + opts.timeoutMs

  const stop = () => {
    over = true
    if (timer) clearTimeout(timer)
    timer = undefined
    unlisten()
  }
  const tick = async () => {
    timer = undefined
    running = true
    let next: OAuthEstablished<R>
    try {
      next = await opts.establish(code)
    } catch {
      next = { status: 'pending' }
    }
    running = false
    if (over) return
    if (next.status === 'done') {
      stop()
      await opts.onDone(next.result)
      return
    }
    if (next.status === 'dead' || Date.now() > deadline) {
      stop()
      opts.onExpired()
      return
    }
    timer = setTimeout(() => { void tick() }, opts.pollMs)
  }
  const unlisten = listenForOAuthCode(opts.popup, (c) => {
    if (code || over) return
    code = c
    if (running) return
    if (timer) clearTimeout(timer)
    void tick()
  }, opts.origin)
  timer = setTimeout(() => { void tick() }, opts.pollMs)
  return stop
}
