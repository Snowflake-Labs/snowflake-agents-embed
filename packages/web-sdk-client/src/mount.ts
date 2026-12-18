// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// mount(): puts the chat iframe in a container and answers its bridge requests. The iframe is pinned
// to the edge origin; a message from any other origin or window is ignored, and nothing is posted
// before the iframe proves it is ours by echoing the nonce from its URL fragment.
import {
  BridgeRejection,
  NONCE,
  THEME_MODES,
  checkContext,
  isActionKind,
  isEnvelope,
  isSupportedVersion,
  nextId,
  normalizeAllowedActions,
  parseEdgeOrigin,
  randomNonce,
  reply,
  request,
  type ActionRequest,
  type ActionResult,
  type EmbedEvent,
  type Envelope,
  type HelloData,
  type InitData,
  type PageContext,
  type PagePushType,
  type ThemeMode,
  type TokenData,
  type WebAction,
} from './protocol.js'

export type TokenProvider = () => Promise<string | TokenData> | string | TokenData
export type ActionHandler = (action: WebAction, meta: { messageId?: string }) => Promise<ActionResult | void> | ActionResult | void

export interface MountOptions {
  /** The edge origin, e.g. https://agents.example.com. */
  edgeUrl: string
  /** Agent FQN (DB.SCHEMA.AGENT). Defaults to the server's default agent. */
  agent?: string
  /** Returns a user token (embedder-jwt or oidc). Omit for service mode. */
  getToken?: TokenProvider
  context?: PageContext
  /** Action kinds the page will handle. The server's ceiling narrows this further; default none. */
  allowedActions?: string[]
  onAction?: ActionHandler
  theme?: ThemeMode
  /** Grants the iframe the microphone for dictation. Off by default. */
  allowMicrophone?: boolean
  /** Accessible name for the iframe. */
  title?: string
  /** Fails `ready` if the iframe has not said hello within this many ms. Default 15 s. */
  handshakeTimeoutMs?: number
}

export interface EmbedEventMap {
  ready: { agent?: string }
  error: { message: string }
  authError: { message: string; status?: number }
  action: { action: WebAction; result: ActionResult }
  threadChange: { threadId: string | null }
  agentChange: { agent: string }
}

export type EmbedEventName = keyof EmbedEventMap

export interface EmbedHandle {
  readonly iframe: HTMLIFrameElement
  /** Resolves after the handshake; rejects if it times out or the embed is destroyed first. */
  readonly ready: Promise<void>
  setContext(context: PageContext | null): void
  setTheme(theme: ThemeMode): void
  setAgent(agent: string): void
  newThread(): void
  on<K extends EmbedEventName>(name: K, fn: (detail: EmbedEventMap[K]) => void): () => void
  destroy(): void
}

const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads'

export function mount(target: HTMLElement | string, options: MountOptions): EmbedHandle {
  const host = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : target
  if (!host) throw new Error(`snowflake-agents: no element matches ${String(target)}`)
  const edgeOrigin = parseEdgeOrigin(options.edgeUrl.replace(/\/+$/, '/'))
  if (!edgeOrigin) throw new Error('snowflake-agents: edgeUrl must be an https origin (http only for localhost)')
  if (options.theme !== undefined && !THEME_MODES.includes(options.theme)) throw new Error(`snowflake-agents: unknown theme ${options.theme}`)

  let context: PageContext | undefined
  if (options.context) context = assertContext(options.context)
  let agent = options.agent
  let theme: ThemeMode = options.theme ?? 'auto'
  const allowed = normalizeAllowedActions(options.allowedActions ?? [])
  const nonce = randomNonce()

  const iframe = document.createElement('iframe')
  iframe.title = options.title ?? 'Snowflake agent chat'
  iframe.setAttribute('sandbox', SANDBOX)
  iframe.setAttribute('allow', options.allowMicrophone ? `clipboard-write; microphone ${edgeOrigin}` : 'clipboard-write')
  iframe.setAttribute('referrerpolicy', 'strict-origin')
  iframe.style.cssText = 'border:0;width:100%;height:100%;display:block'
  iframe.src = `${edgeOrigin}/embed/?po=${encodeURIComponent(location.origin)}#n=${nonce}`

  const listeners = new Map<EmbedEventName, Set<(d: never) => void>>()
  const emit = <K extends EmbedEventName>(name: K, detail: EmbedEventMap[K]): void => {
    for (const fn of listeners.get(name) ?? []) {
      try {
        ;(fn as (d: EmbedEventMap[K]) => void)(detail)
      } catch (e) {
        console.error('[snowflake-agents] listener failed', e)
      }
    }
  }

  let connected = false
  let destroyed = false
  const ranActions = new Set<string>()
  let settle!: { resolve: () => void; reject: (e: Error) => void }
  const ready = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
  ready.catch(() => {}) // a caller that never awaits ready must not see an unhandled rejection
  const timer = setTimeout(() => fail('The agent chat did not load. Check edgeUrl and the edge ALLOWED_EMBED_ORIGINS.'), options.handshakeTimeoutMs ?? 15_000)

  function fail(message: string): void {
    if (connected || destroyed) return
    settle.reject(new Error(message))
    emit('error', { message })
  }

  const post = (msg: Envelope): void => iframe.contentWindow?.postMessage(msg, edgeOrigin)
  const push = (type: PagePushType, data?: unknown): void => {
    if (connected) post(request(nextId(), type, data))
  }

  async function answer(msg: Envelope): Promise<void> {
    try {
      post(reply(msg.id, true, { data: await handle(msg) }))
    } catch (e) {
      post(reply(msg.id, false, { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  async function handle(msg: Envelope): Promise<unknown> {
    switch (msg.type) {
      case 'getToken': {
        if (!options.getToken) throw new BridgeRejection('This page did not configure getToken.')
        const t = await options.getToken()
        const out: TokenData = typeof t === 'string' ? { token: t } : t
        if (!out || typeof out.token !== 'string' || !out.token) throw new BridgeRejection('getToken returned no token.')
        return { token: out.token, ...(typeof out.expiresIn === 'number' ? { expiresIn: out.expiresIn } : {}) }
      }
      case 'action':
        return runAction(msg.data as ActionRequest)
      case 'event':
        onEvent(msg.data as EmbedEvent)
        return undefined
      default:
        throw new BridgeRejection(`Unsupported request ${String(msg.type)}.`)
    }
  }

  async function runAction(req: ActionRequest | undefined): Promise<ActionResult> {
    const action = req?.action
    if (!action || !isActionKind(action.kind)) return { ok: false, message: 'Not applied: unknown action.' }
    if (!allowed.includes(action.kind)) return { ok: false, message: `Not applied: this page does not allow ${action.kind}.` }
    const key = req.messageId ? `${req.messageId}:${JSON.stringify(action)}` : undefined
    if (key && ranActions.has(key)) return { ok: false, message: 'Already applied.' }
    if (key) ranActions.add(key)
    let result: ActionResult
    if (!options.onAction) result = { ok: false, message: 'Not applied: this page has no action handler.' }
    else {
      try {
        result = (await options.onAction(action, { messageId: req.messageId })) ?? { ok: true }
      } catch (e) {
        result = { ok: false, message: e instanceof Error ? e.message : String(e) }
      }
    }
    emit('action', { action, result })
    return { ok: result.ok === true, ...(typeof result.message === 'string' ? { message: result.message.slice(0, 500) } : {}) }
  }

  function onEvent(ev: EmbedEvent | undefined): void {
    if (!ev || typeof ev !== 'object') return
    if (ev.type === 'threadChange') emit('threadChange', { threadId: typeof ev.threadId === 'string' ? ev.threadId : null })
    else if (ev.type === 'agentChange' && typeof ev.agent === 'string') {
      agent = ev.agent
      emit('agentChange', { agent: ev.agent })
    } else if (ev.type === 'authError') emit('authError', { message: String(ev.message ?? ''), ...(typeof ev.status === 'number' ? { status: ev.status } : {}) })
    else if (ev.type === 'error') emit('error', { message: String(ev.message ?? '') })
  }

  function onMessage(ev: MessageEvent): void {
    if (destroyed || ev.origin !== edgeOrigin || ev.source !== iframe.contentWindow) return
    const msg = ev.data
    if (!isEnvelope(msg) || !isSupportedVersion(msg.v) || msg.type === undefined) return
    if (msg.type === 'hello') {
      const n = (msg.data as HelloData | undefined)?.nonce
      if (typeof n !== 'string' || !NONCE.test(n) || n !== nonce) return
      const init: InitData = {
        ...(agent ? { agent } : {}),
        allowedActions: allowed,
        theme,
        ...(context ? { context } : {}),
        allowMicrophone: options.allowMicrophone === true,
        hasTokenProvider: !!options.getToken,
      }
      const first = !connected
      connected = true
      clearTimeout(timer)
      post(reply(msg.id, true, { data: init }))
      if (first) {
        settle.resolve()
        emit('ready', agent ? { agent } : {})
      }
      return
    }
    if (connected) void answer(msg)
  }

  window.addEventListener('message', onMessage)
  host.appendChild(iframe)

  return {
    iframe,
    ready,
    setContext(next) {
      context = next ? assertContext(next) : undefined
      push('setContext', context ?? null)
    },
    setTheme(next) {
      if (!THEME_MODES.includes(next)) throw new Error(`snowflake-agents: unknown theme ${next}`)
      theme = next
      push('setTheme', next)
    },
    setAgent(next) {
      agent = next
      push('setAgent', next)
    },
    newThread() {
      push('newThread')
    },
    on(name, fn) {
      let set = listeners.get(name)
      if (!set) listeners.set(name, (set = new Set()))
      set.add(fn as (d: never) => void)
      return () => set!.delete(fn as (d: never) => void)
    },
    destroy() {
      if (destroyed) return
      clearTimeout(timer)
      if (!connected) settle.reject(new Error('The embed was destroyed.'))
      destroyed = true
      window.removeEventListener('message', onMessage)
      listeners.clear()
      iframe.remove()
    },
  }
}

function assertContext(input: PageContext): PageContext {
  const checked = checkContext(input)
  if (!checked.ok) throw new Error(`snowflake-agents: ${checked.error}`)
  return checked.value
}
