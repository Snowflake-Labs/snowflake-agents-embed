// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { createHash, timingSafeEqual } from 'node:crypto'

const digest = (v: string) => createHash('sha256').update(v).digest()

/**
 * Constant-time string compare; a missing value on either side never matches. Both sides are
 * hashed first so the compare runs on equal-length buffers and a length mismatch leaks nothing.
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  return timingSafeEqual(digest(a), digest(b))
}
