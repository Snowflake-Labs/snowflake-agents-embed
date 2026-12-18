// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// React wrapper. The iframe mounts once per edgeUrl / allowedActions / microphone / token-provider
// presence; agent, theme and context update in place, and callbacks are read through refs so a new
// function identity on each render never remounts the chat.
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { mount, type ActionHandler, type EmbedEventMap, type EmbedHandle, type MountOptions, type TokenProvider } from './mount.js'

export interface SnowflakeAgentOptions extends Omit<MountOptions, 'getToken' | 'onAction'> {
  getToken?: TokenProvider
  onAction?: ActionHandler
  onReady?: (detail: EmbedEventMap['ready']) => void
  onError?: (detail: EmbedEventMap['error']) => void
  onAuthError?: (detail: EmbedEventMap['authError']) => void
  onThreadChange?: (detail: EmbedEventMap['threadChange']) => void
  onAgentChange?: (detail: EmbedEventMap['agentChange']) => void
}

export interface SnowflakeAgent {
  containerRef: RefObject<HTMLDivElement | null>
  handle: EmbedHandle | null
}

export function useSnowflakeAgent(options: SnowflakeAgentOptions): SnowflakeAgent {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [handle, setHandle] = useState<EmbedHandle | null>(null)
  const latest = useRef(options)
  latest.current = options
  const { edgeUrl, allowMicrophone, title } = options
  const actionsKey = (options.allowedActions ?? []).join(' ')
  const hasToken = !!options.getToken

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const o = latest.current
    const h = mount(el, {
      edgeUrl,
      agent: o.agent,
      theme: o.theme,
      context: o.context,
      title,
      allowMicrophone,
      handshakeTimeoutMs: o.handshakeTimeoutMs,
      allowedActions: actionsKey ? actionsKey.split(' ') : [],
      getToken: hasToken ? () => latest.current.getToken!() : undefined,
      onAction: (action, meta) => latest.current.onAction?.(action, meta) ?? { ok: false, message: 'Not applied: this page has no action handler.' },
    })
    h.on('ready', (d) => latest.current.onReady?.(d))
    h.on('error', (d) => latest.current.onError?.(d))
    h.on('authError', (d) => latest.current.onAuthError?.(d))
    h.on('threadChange', (d) => latest.current.onThreadChange?.(d))
    h.on('agentChange', (d) => latest.current.onAgentChange?.(d))
    setHandle(h)
    return () => {
      h.destroy()
      setHandle(null)
    }
  }, [edgeUrl, allowMicrophone, title, actionsKey, hasToken])

  const contextKey = options.context ? JSON.stringify(options.context) : ''
  useEffect(() => {
    handle?.setContext(latest.current.context ?? null)
  }, [handle, contextKey])
  useEffect(() => {
    if (handle && options.theme) handle.setTheme(options.theme)
  }, [handle, options.theme])
  useEffect(() => {
    if (handle && options.agent) handle.setAgent(options.agent)
  }, [handle, options.agent])

  return { containerRef, handle }
}

export interface SnowflakeAgentChatProps extends SnowflakeAgentOptions {
  className?: string
  style?: CSSProperties
}

export function SnowflakeAgentChat({ className, style, ...options }: SnowflakeAgentChatProps) {
  const { containerRef } = useSnowflakeAgent(options)
  return <div ref={containerRef} className={className} style={{ height: '100%', ...style }} />
}

export type { EmbedHandle, MountOptions } from './mount.js'
export type { ActionResult, PageContext, ThemeMode, WebAction } from './protocol.js'
