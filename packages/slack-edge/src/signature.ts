// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Slack request signing: v0=hex(HMAC-SHA256(signing secret, "v0:<ts>:<raw body>")), with the
// timestamp within 300 s of now. Checked over the exact bytes that are forwarded.
import { BodyTooLargeError } from '@snowflake-agents-embed/edge-core/body-limit'

export const MAX_SKEW_S = 300

const enc = new TextEncoder()

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Constant-time over the longer input, so neither length nor content leaks through timing. */
function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a)
  const y = enc.encode(b)
  const n = Math.max(x.length, y.length)
  let diff = x.length ^ y.length
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

export async function slackSignature(secret: string, timestamp: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const prefix = enc.encode(`v0:${timestamp}:`)
  const message = new Uint8Array(prefix.length + body.length)
  message.set(prefix)
  message.set(body, prefix.length)
  return `v0=${hex(await crypto.subtle.sign('HMAC', key, message))}`
}

export async function verifySlackSignature(
  headers: Headers,
  body: Uint8Array,
  secret: string,
  nowS = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const ts = headers.get('X-Slack-Request-Timestamp') ?? ''
  const sig = headers.get('X-Slack-Signature') ?? ''
  if (!/^\d{1,12}$/.test(ts) || !sig.startsWith('v0=')) return false
  if (Math.abs(nowS - Number(ts)) > MAX_SKEW_S) return false
  return timingSafeEqual(await slackSignature(secret, ts, body), sig)
}

/** Reads the whole body as bytes, throwing BodyTooLargeError past maxBytes. */
export async function readBytesCapped(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new BodyTooLargeError()
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}
