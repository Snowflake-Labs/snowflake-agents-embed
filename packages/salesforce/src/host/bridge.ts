/**
 * postMessage client for the LWC that hosts this page. The peer is pinned to the Lightning origin
 * validated in params.ts; messages from any other source or origin are ignored and nothing is ever
 * posted with targetOrigin '*'.
 */
import { pageParams } from './params.js'

export const BRIDGE_SOURCE = 'snowflake-agents'
const REQUEST_TIMEOUT_MS = 15_000

export interface BridgeRecordContext {
  objectApiName: string
  recordId: string
  recordName?: string
  fields: Record<string, string | number | boolean | null>
}

export interface BridgeInit {
  context: BridgeRecordContext | null
  user: { name?: string; locale?: string }
  settings: { agentFqn?: string; allowWriteback: boolean; writebackKinds: string[] }
}

export type BridgeRequest =
  | { type: 'init' }
  | { type: 'getJwt' }
  | { type: 'action'; action: Record<string, unknown> }

interface BridgeResponse {
  src: typeof BRIDGE_SOURCE
  id: string
  ok: boolean
  data?: unknown
  error?: string
}

/** The LWC answered with ok:false (e.g. the Apex call failed), as opposed to a timeout or no parent. */
export class BridgeRejection extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BridgeRejection'
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

export interface BridgeOptions {
  parentOrigin: string | null
  target?: Window | null
  listenOn?: Window
  timeoutMs?: number
}

export class Bridge {
  private pending = new Map<string, Pending>()
  private seq = 0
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

  /** True only when a trusted parent origin and window are known. */
  get connected(): boolean {
    return !!this.origin && !!this.target
  }

  request<T = unknown>(req: BridgeRequest): Promise<T> {
    if (!this.origin || !this.target) return Promise.reject(new Error('Not running inside Salesforce.'))
    const id = `${Date.now().toString(36)}-${++this.seq}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Salesforce did not respond.'))
      }, this.timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.target!.postMessage({ src: BRIDGE_SOURCE, v: 1, id, ...req }, this.origin!)
    })
  }

  dispose(): void {
    this.listenOn.removeEventListener('message', this.onMessage)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error('Bridge closed.'))
    }
    this.pending.clear()
  }

  private handle(ev: MessageEvent): void {
    if (ev.origin !== this.origin || (this.target && ev.source !== this.target)) return
    const msg = ev.data as Partial<BridgeResponse> | null
    if (!msg || typeof msg !== 'object' || msg.src !== BRIDGE_SOURCE || typeof msg.id !== 'string') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.data)
    else p.reject(new BridgeRejection(typeof msg.error === 'string' && msg.error ? msg.error : 'Salesforce rejected the request.'))
  }
}

let shared: Bridge | null = null

export function getBridge(): Bridge {
  if (!shared) shared = new Bridge({ parentOrigin: pageParams.parentOrigin })
  return shared
}

export function setBridgeForTest(b: Bridge | null): void {
  shared?.dispose()
  shared = b
}
