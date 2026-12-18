/**
 * postMessage client for the SAP-side bridge (the Fiori launchpad shell plugin, the object page section, the
 * Work Zone plugin or the SAP GUI bridge page) that frames this page. The peer is pinned to the SAP origin
 * validated in params.ts; messages from any other source or origin are ignored and nothing is ever posted
 * with targetOrigin '*'. The wire format is the shared {src:'snowflake-agents', v:1, id, type} envelope.
 */
import { pageParams } from './params.js'

export const BRIDGE_SOURCE = 'snowflake-agents'
const REQUEST_TIMEOUT_MS = 15_000

export type BridgeFieldValue = string | number | boolean | null

/** The SAP object in front of the user: read in ABAP from an allowlisted CDS view under the user's own authorizations. */
export interface BridgeObjectContext {
  /** FLP semantic object, e.g. SalesOrder. */
  semanticObject: string
  /** FLP action, e.g. manage or display. */
  action?: string
  /** The business key, e.g. the sales order number. */
  key?: string
  displayValue?: string
  /** Allowlisted fields (ZSFAGENTS_CTX); values are already filtered by the user's authorizations. */
  fields: Record<string, BridgeFieldValue>
}

export interface BridgeSettings {
  agentFqn?: string
  allowWriteback: boolean
  writebackKinds: string[]
  /** Fields updateField may set on the current object (ZSFAGENTS_CFG ∩ the plugin config). */
  updatableFields?: string[]
  /** Business objects createDraft may create (ZSFAGENTS_CFG ∩ the plugin config). */
  createObjects?: string[]
}

export type BridgeSurface = 'flp' | 'object-page' | 'workzone' | 'gui'

export interface BridgeInit {
  context: BridgeObjectContext | null
  user: { name?: string; locale?: string }
  settings: BridgeSettings
  surface?: BridgeSurface
  /** e.g. "Fiori launchpad" or "SAP Build Work Zone". */
  surfaceName?: string
  /** SID/client, e.g. S4H/100. */
  system?: string
  /** The running app's intent, e.g. SalesOrder-manage. */
  app?: string
  theme?: 'light' | 'dark'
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

/** The SAP side answered with ok:false (e.g. the ICF service refused), as opposed to a timeout or no parent. */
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
  private readonly listeners = new Set<(init: BridgeInit) => void>()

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
    if (!this.origin || !this.target) return Promise.reject(new Error('Not running inside SAP.'))
    const id = `${Date.now().toString(36)}-${++this.seq}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('SAP did not respond.'))
      }, this.timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.target!.postMessage({ src: BRIDGE_SOURCE, v: 1, id, ...req }, this.origin!)
    })
  }

  /** The host pushes `contextChanged` when the user moves to another app or object (the side panel outlives one app). */
  onContextChanged(listener: (init: BridgeInit) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    this.listeners.clear()
    this.listenOn.removeEventListener('message', this.onMessage)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error('Bridge closed.'))
    }
    this.pending.clear()
  }

  private handle(ev: MessageEvent): void {
    if (ev.origin !== this.origin || (this.target && ev.source !== this.target)) return
    const msg = ev.data as (Partial<BridgeResponse> & { type?: unknown }) | null
    if (!msg || typeof msg !== 'object' || msg.src !== BRIDGE_SOURCE) return
    if (msg.type === 'contextChanged' && msg.id === undefined) {
      if (msg.data && typeof msg.data === 'object') for (const l of this.listeners) l(msg.data as BridgeInit)
      return
    }
    if (typeof msg.id !== 'string') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.data)
    else p.reject(new BridgeRejection(typeof msg.error === 'string' && msg.error ? msg.error : 'SAP rejected the request.'))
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
