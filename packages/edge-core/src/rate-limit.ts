// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// A per-key request limiter for the edge. On Cloudflare it uses a Workers rate-limit binding
// (`ratelimits` in wrangler.jsonc), which counts per colo and is approximate by design. Without a
// binding (the Node edge, or a Worker deployed without one) it falls back to a fixed window in
// process memory, which is exact for one Node replica and per isolate on a Worker.

/** The Workers rate-limit binding; its limit and period live in wrangler.jsonc. */
export interface RateLimitBinding {
  limit(opts: { key: string }): Promise<{ success: boolean }>
}

export interface EdgeRateLimiter {
  /** False when `key` is over its limit. */
  allow(key: string): Promise<boolean>
}

export const MAX_TRACKED_KEYS = 10_000

export function createEdgeRateLimiter(opts: {
  /** Fallback limit, `max` requests per `windowMs`; match it to the binding's config. */
  windowMs: number
  max: number
  now?: () => number
  maxKeys?: number
}): (binding?: RateLimitBinding) => EdgeRateLimiter {
  const now = opts.now ?? Date.now
  const maxKeys = opts.maxKeys ?? MAX_TRACKED_KEYS
  const windows = new Map<string, { start: number; count: number }>()

  const memory: EdgeRateLimiter = {
    async allow(key) {
      const t = now()
      let w = windows.get(key)
      if (!w || t - w.start >= opts.windowMs) {
        windows.delete(key)
        if (windows.size >= maxKeys) {
          for (const [k, v] of windows) if (t - v.start >= opts.windowMs) windows.delete(k)
          // Still full: drop the oldest so a key-rotation flood cannot grow the map.
          while (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string)
        }
        w = { start: t, count: 0 }
        windows.set(key, w)
      }
      w.count++
      return w.count <= opts.max
    },
  }

  return (binding) =>
    binding
      ? {
          async allow(key) {
            try {
              return (await binding.limit({ key })).success
            } catch {
              // A broken binding must not take the edge down; fall back to this isolate's count.
              return memory.allow(key)
            }
          },
        }
      : memory
}
