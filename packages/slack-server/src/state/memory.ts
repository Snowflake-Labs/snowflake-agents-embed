// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { KvStore } from './store.js'

/**
 * In-process KV for local dev, tests and an explicit single replica (SLACK_SINGLE_REPLICA=1).
 * Bounded; the oldest key is evicted first. Claims expire like the table store's.
 */
export class MemoryKv implements KvStore {
  private map = new Map<string, string>()
  private expires = new Map<string, number>()
  constructor(private readonly maxKeys = 10_000, private readonly now: () => number = Date.now) {}

  private live(key: string): boolean {
    const at = this.expires.get(key)
    if (at === undefined || at > this.now()) return this.map.has(key)
    this.map.delete(key)
    this.expires.delete(key)
    return false
  }

  async get(key: string): Promise<string | undefined> {
    return this.live(key) ? this.map.get(key) : undefined
  }

  async set(key: string, value: string | undefined): Promise<void> {
    this.put(key, value, undefined)
  }

  async claim(key: string, ttlS: number): Promise<boolean> {
    if (this.live(key)) return false
    this.put(key, '1', this.now() + ttlS * 1000)
    return true
  }

  private put(key: string, value: string | undefined, expiresAt: number | undefined): void {
    this.map.delete(key)
    this.expires.delete(key)
    if (value === undefined) return
    this.map.set(key, value)
    if (expiresAt !== undefined) this.expires.set(key, expiresAt)
    if (this.map.size > this.maxKeys) {
      const oldest = this.map.keys().next().value as string
      this.map.delete(oldest)
      this.expires.delete(oldest)
    }
  }

  get size(): number {
    return this.map.size
  }
}
