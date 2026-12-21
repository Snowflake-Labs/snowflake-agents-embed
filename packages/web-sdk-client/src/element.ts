// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// <snowflake-agent-chat edge-url agent allowed-actions theme allow-microphone>. The token provider,
// context and action handler are properties, never attributes, so no credential lands in the DOM.
// Embed events re-dispatch as `snowflake-agent:<name>` CustomEvents.
import { mount, type ActionHandler, type EmbedEventName, type EmbedHandle, type TokenProvider } from './mount.js'
import type { PageContext, ThemeMode } from './protocol.js'

const EVENTS: EmbedEventName[] = ['ready', 'error', 'authError', 'action', 'threadChange', 'agentChange']
const REMOUNT = ['edge-url', 'allowed-actions', 'allow-microphone']

const Base: typeof HTMLElement = typeof HTMLElement === 'undefined' ? (class {} as unknown as typeof HTMLElement) : HTMLElement

export class SnowflakeAgentChatElement extends Base {
  static observedAttributes = ['edge-url', 'agent', 'allowed-actions', 'theme', 'allow-microphone']

  #handle: EmbedHandle | null = null
  #tokenProvider?: TokenProvider
  #actionHandler?: ActionHandler
  #context?: PageContext
  #scheduled = false

  get handle(): EmbedHandle | null {
    return this.#handle
  }

  get tokenProvider(): TokenProvider | undefined {
    return this.#tokenProvider
  }
  set tokenProvider(fn: TokenProvider | undefined) {
    const had = !!this.#tokenProvider
    this.#tokenProvider = fn
    // The iframe learns at handshake whether a provider exists, so adding one later remounts.
    if (had !== !!fn) this.#remount()
  }

  get actionHandler(): ActionHandler | undefined {
    return this.#actionHandler
  }
  set actionHandler(fn: ActionHandler | undefined) {
    this.#actionHandler = fn
  }

  get context(): PageContext | undefined {
    return this.#context
  }
  set context(ctx: PageContext | undefined) {
    this.#context = ctx
    this.#handle?.setContext(ctx ?? null)
  }

  connectedCallback(): void {
    if (!this.style.display) this.style.display = 'block'
    this.#remount()
  }

  disconnectedCallback(): void {
    this.#handle?.destroy()
    this.#handle = null
  }

  attributeChangedCallback(name: string, prev: string | null, next: string | null): void {
    if (prev === next || !this.isConnected) return
    if (REMOUNT.includes(name) || !this.#handle) this.#remount()
    else if (name === 'agent' && next) this.#handle.setAgent(next)
    else if (name === 'theme' && next) this.#handle.setTheme(next as ThemeMode)
  }

  /** Coalesces attribute and property changes made in the same task into one mount. */
  #remount(): void {
    if (this.#scheduled) return
    this.#scheduled = true
    queueMicrotask(() => {
      this.#scheduled = false
      if (!this.isConnected) return
      this.#handle?.destroy()
      this.#handle = null
      const edgeUrl = this.getAttribute('edge-url')
      if (!edgeUrl) return
      try {
        this.#handle = mount(this, {
          edgeUrl,
          agent: this.getAttribute('agent') || undefined,
          allowedActions: (this.getAttribute('allowed-actions') ?? '').split(/[\s,]+/).filter(Boolean),
          theme: (this.getAttribute('theme') as ThemeMode | null) ?? undefined,
          allowMicrophone: this.hasAttribute('allow-microphone'),
          context: this.#context,
          getToken: this.#tokenProvider ? () => this.#tokenProvider!() : undefined,
          onAction: (action, meta) => this.#actionHandler?.(action, meta) ?? { ok: false, message: 'Not applied: this page has no action handler.' },
        })
      } catch (e) {
        this.dispatchEvent(new CustomEvent('snowflake-agent:error', { detail: { message: (e as Error).message } }))
        return
      }
      for (const name of EVENTS) {
        this.#handle.on(name, (detail) => this.dispatchEvent(new CustomEvent(`snowflake-agent:${name}`, { detail })))
      }
    })
  }
}

/** Registers the element. A tag other than the default gets its own subclass, since a constructor can back only one tag. */
export function defineSnowflakeAgentChat(tag = 'snowflake-agent-chat'): void {
  if (typeof customElements === 'undefined' || customElements.get(tag)) return
  customElements.define(tag, tag === 'snowflake-agent-chat' ? SnowflakeAgentChatElement : class extends SnowflakeAgentChatElement {})
}
