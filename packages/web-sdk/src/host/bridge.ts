// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// postMessage client for the embedding page. The peer is pinned to the parent origin from
// frame.ts and to window.parent; nothing is posted with targetOrigin '*'. Pushes from the page
// are dispatched only after the hello handshake and are never answered (the SDK ignores replies
// to pushes).
import {
  BridgeRejection,
  REQUEST_TIMEOUT_MS,
  isEnvelope,
  isSupportedVersion,
  nextId,
  request,
  type EmbedEvent,
  type FrameRequestType,
  type InitData,
  type PagePushType,
} from '@snowflake-agents/web-sdk/protocol'

const PUSHES: readonly string[] = ['setContext', 'setTheme', 'setAgent', 'newThread'] satisfies PagePushType[]

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
export type PushHandler = (type: PagePushType, data: unknown) => void

export interface BridgeOptions {
  parentOrigin: string | null
  target?: Window | null
  listenOn?: Window
  timeoutMs?: number
}

export class Bridge {
  private pending = new Map<string, Pending>()
  private pushHandlers = new Set<PushHandler>()
  private shaken = false
  private readonly origin: string | null
  private readonly target: Window | null
  private readonly listenOn: Window
  private readonly timeoutMs: number
  private readonly onMessage = (ev: MessageEvent) => this.handle(ev)

  constructor(opts: BridgeOptions) {
    this.origin = opts.parentOrigin
    this.listenOn = opts.listenOn ?? window
    this.target = opts.target === undefined ? (window.parent !== window ? window.parent : null) : opts.target
    this.timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS
    this.listenOn.addEventListener('message', this.onMessage)
  }

  get connected(): boolean {
    return !!this.origin && !!this.target
  }

  get parentOrigin(): string | null {
    return this.origin
  }

  /** Sends hello with the SDK's nonce; the reply is the embedder's InitData. */
  async handshake(nonce: string): Promise<InitData> {
    const init = await this.request<InitData>('hello', { nonce })
    this.shaken = true
    return init
  }

  request<T = unknown>(type: FrameRequestType, data?: unknown): Promise<T> {
    if (!this.origin || !this.target) return Promise.reject(new Error('Not embedded by a trusted page.'))
    const id = nextId()
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('The embedding page did not respond.'))
      }, this.timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.target!.postMessage(request(id, type, data), this.origin!)
    })
  }

  /** Fire-and-forget event to the page; a page that never answers is not an error. */
  notify(event: EmbedEvent): void {
    if (!this.shaken) return
    this.request('event', event).catch(() => {})
  }

  onPush(fn: PushHandler): () => void {
    this.pushHandlers.add(fn)
    return () => { this.pushHandlers.delete(fn) }
  }

  dispose(): void {
    this.listenOn.removeEventListener('message', this.onMessage)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error('Bridge closed.'))
    }
    this.pending.clear()
    this.pushHandlers.clear()
  }

  private handle(ev: MessageEvent): void {
    if (!this.origin || ev.origin !== this.origin || ev.source !== this.target) return
    const msg = ev.data
    if (!isEnvelope(msg) || !isSupportedVersion(msg.v)) return
    if (msg.type !== undefined) {
      if (this.shaken && PUSHES.includes(msg.type)) this.pushHandlers.forEach((fn) => fn(msg.type as PagePushType, msg.data))
      return
    }
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.data)
    else p.reject(new BridgeRejection(typeof msg.error === 'string' && msg.error ? msg.error : 'The embedding page rejected the request.'))
  }
}

let shared: Bridge | null = null

export function getBridge(): Bridge {
  if (!shared) throw new Error('Bridge not initialised.')
  return shared
}

export function setBridge(b: Bridge | null): void {
  shared?.dispose()
  shared = b
}
