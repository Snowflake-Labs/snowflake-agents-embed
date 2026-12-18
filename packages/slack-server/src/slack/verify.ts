// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createHmac } from 'node:crypto'
import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'

/** Slack's documented replay window. */
export const MAX_SKEW_S = 300

/**
 * Verifies X-Slack-Signature: `v0=` + hex HMAC-SHA256 over `v0:<timestamp>:<raw body>`.
 * The body must be the exact bytes Slack sent - verify before any parsing.
 */
export function verifySlackSignature(opts: {
  signingSecret: string
  timestamp: string | undefined
  signature: string | undefined
  rawBody: string
  nowS?: number
}): boolean {
  const { signingSecret, timestamp, signature, rawBody } = opts
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false
  const now = opts.nowS ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_S) return false
  const expected = 'v0=' + createHmac('sha256', signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex')
  return safeEqual(expected, signature)
}

/** Test and dev helper: the headers Slack would send for `rawBody`. */
export function signSlackRequest(signingSecret: string, rawBody: string, nowS = Math.floor(Date.now() / 1000)) {
  const ts = String(nowS)
  return {
    'X-Slack-Request-Timestamp': ts,
    'X-Slack-Signature': 'v0=' + createHmac('sha256', signingSecret).update(`v0:${ts}:${rawBody}`).digest('hex'),
  }
}
