// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Test helpers: plays the iframe side of the bridge against a mounted embed.
import { vi } from 'vitest'
import { request, type Envelope, type MessageType } from './protocol.js'

export const EDGE = 'https://edge.example.com'

export interface FakeFrame {
  iframe: HTMLIFrameElement
  postMessage: ReturnType<typeof vi.fn>
  nonce: string
  posted: Envelope[]
  /** Dispatches a message as if the iframe sent it. */
  send(type: MessageType, data?: unknown, opts?: { origin?: string; source?: unknown; id?: string }): string
  /** Sends a request and resolves with the page's reply. */
  ask<T = unknown>(type: MessageType, data?: unknown): Promise<Envelope<T>>
  hello(): Promise<Envelope>
}

let seq = 0

export function fakeFrame(iframe: HTMLIFrameElement): FakeFrame {
  const posted: Envelope[] = []
  // happy-dom does not load iframes in tests, so the frame gets a stub window the bridge posts into.
  const win = { postMessage: vi.fn((msg: Envelope) => void posted.push(msg)) }
  Object.defineProperty(iframe, 'contentWindow', { configurable: true, get: () => win })
  const nonce = new URL(iframe.src).hash.replace(/^#n=/, '')
  const send: FakeFrame['send'] = (type, data, opts = {}) => {
    const id = opts.id ?? `t${++seq}`
    window.dispatchEvent(
      new MessageEvent('message', {
        data: request(id, type, data),
        origin: opts.origin ?? EDGE,
        source: (opts.source ?? win) as unknown as MessageEventSource,
      }),
    )
    return id
  }
  const ask: FakeFrame['ask'] = async (type, data) => {
    const id = send(type, data)
    await vi.waitFor(() => {
      if (!posted.some((m) => m.id === id)) throw new Error(`no reply to ${type}`)
    })
    return posted.find((m) => m.id === id) as never
  }
  return { iframe, postMessage: win.postMessage, nonce, posted, send, ask, hello: () => ask('hello', { nonce }) }
}
