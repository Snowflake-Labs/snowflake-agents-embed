// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0

/** At most this many fences auto-run per answer (auto-apply scope); the rest need a click. */
export const MAX_AUTO_APPLY_FENCES = 3
const MAX_SCOPES = 200

const slots = new Map<string, Set<string>>()

/**
 * For host chips that keep their own run state (Tableau): may the fence `key` auto-run in the live
 * answer `scope`? True for a key the scope already holds (a remount), or while the scope has fewer
 * than MAX_AUTO_APPLY_FENCES keys (the key is then recorded). Without a scope nothing auto-runs.
 */
export function takeAutoApplySlot(scope: string | undefined, key: string): boolean {
  if (!scope) return false
  let keys = slots.get(scope)
  if (keys?.has(key)) return true
  if (keys && keys.size >= MAX_AUTO_APPLY_FENCES) return false
  if (!keys) {
    keys = new Set()
    slots.set(scope, keys)
    if (slots.size > MAX_SCOPES) slots.delete(slots.keys().next().value!)
  }
  keys.add(key)
  return true
}

/** Test-only. */
export function resetAutoApplySlotsForTest(): void {
  slots.clear()
}
