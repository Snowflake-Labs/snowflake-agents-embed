// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Test helper: a Bridge whose request/notify are spies.
import { vi } from 'vitest'
import { setBridge, type Bridge } from '../host/bridge.js'

export function fakeBridge(answers: Partial<Record<string, (data: unknown) => unknown>> = {}) {
  const request = vi.fn(async (type: string, data?: unknown) => {
    const fn = answers[type]
    if (!fn) throw new Error(`unexpected ${type}`)
    return fn(data)
  })
  const notify = vi.fn()
  const pushes: Array<(type: string, data: unknown) => void> = []
  const bridge = {
    request,
    notify,
    handshake: (nonce: string) => request('hello', { nonce }),
    onPush: (fn: (type: string, data: unknown) => void) => { pushes.push(fn); return () => {} },
    dispose() {},
  } as unknown as Bridge
  setBridge(bridge)
  return { bridge, request, notify, push: (type: string, data?: unknown) => pushes.forEach((fn) => fn(type, data)) }
}
