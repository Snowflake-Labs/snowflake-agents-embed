// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Copied from the Teams server's share-snapshot (a host may not import another host). Keep the
// two in step: the SPA's share links use the same encoding and SHARE_SIGNING_SECRET HMAC.
import { createHmac } from 'node:crypto'
import { safeEqual } from '@snowflake-agents-embed/cortex-server/crypto/safe-equal'

export interface ShareSnapshot {
  title?: string
  question?: string
  answer?: string
  threadId?: number
}

/** HMAC-SHA256 over the exact `s` parameter text, base64url. */
export function signSnapshotParam(encoded: string, secret: string): string {
  return createHmac('sha256', secret).update(encoded).digest('base64url')
}

/** Keys t=title, q=question, a=answer, id=threadId. Fails closed: no valid HMAC, no snapshot. */
export function decodeSnapshot(encoded: string, sig?: string | null, secret?: string): ShareSnapshot {
  if (!secret || !sig || !safeEqual(signSnapshotParam(encoded, secret), sig)) return {}
  try {
    const raw = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'))
    return {
      title: typeof raw.t === 'string' ? raw.t : undefined,
      question: typeof raw.q === 'string' ? raw.q : undefined,
      answer: typeof raw.a === 'string' ? raw.a : undefined,
      threadId: typeof raw.id === 'number' ? raw.id : undefined,
    }
  } catch {
    return {}
  }
}

/** The snapshot carried by an edge share link (`?s=…&sig=…`), or undefined for any other URL. */
export function snapshotFromUrl(raw: string, edgePublicUrl: string | undefined, secret: string | undefined): ShareSnapshot | undefined {
  if (!edgePublicUrl || !secret) return undefined
  let u: URL
  try { u = new URL(raw) } catch { return undefined }
  if (u.origin !== edgePublicUrl) return undefined
  const s = u.searchParams.get('s')
  if (!s) return undefined
  const snap = decodeSnapshot(s, u.searchParams.get('sig'), secret)
  return snap.question || snap.answer || snap.title ? snap : undefined
}
