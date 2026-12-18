// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Boot: find the parent, shake hands, learn the edge's auth mode, wire the page's pushes.
// Any failure here throws, and bootHost shows its error screen instead of a chat that cannot sign in.
import type { HostBootResult } from '@snowflake-agents-embed/chat-core/host/bootHost'
import type { PagePushType } from '@snowflake-agents/web-sdk/protocol'
import { Bridge, setBridge } from './bridge.js'
import { readFrameParams, type FrameParams } from './frame.js'
import { setDictationAllowed } from './hostAdapter.js'
import { applyInit, contextOrNull, getEmbedState, isThemeMode, setEmbedState, type EdgeAuthMode } from './state.js'

const MODES: readonly EdgeAuthMode[] = ['embedder-jwt', 'oidc', 'keypair-service', 'pat', 'local-pat']

export interface StoreControls {
  setAgent(fqn: string): void
  newThread(): void
}

export interface StartEmbedOptions {
  frame?: FrameParams
  bridge?: Bridge
  fetchImpl?: typeof fetch
}

export async function fetchSessionInfo(fetchImpl: typeof fetch = fetch): Promise<{ mode: EdgeAuthMode; perUserHistory: boolean }> {
  const res = await fetchImpl('/session/info', { credentials: 'omit' })
  if (!res.ok) throw new Error(`/session/info answered HTTP ${res.status}`)
  const body = (await res.json()) as { mode?: unknown; perUserHistory?: unknown }
  if (typeof body.mode !== 'string' || !MODES.includes(body.mode as EdgeAuthMode)) throw new Error('/session/info returned no auth mode')
  return { mode: body.mode as EdgeAuthMode, perUserHistory: body.perUserHistory === true }
}

export function handlePush(store: StoreControls, type: PagePushType, data: unknown): void {
  switch (type) {
    case 'setContext':
      setEmbedState({ context: contextOrNull(data) })
      return
    case 'setTheme':
      if (isThemeMode(data)) setEmbedState({ theme: data })
      return
    case 'setAgent':
      if (typeof data === 'string' && data) {
        setEmbedState({ agent: data })
        store.setAgent(data)
      }
      return
    case 'newThread':
      store.newThread()
  }
}

export async function startEmbed(store: StoreControls, opts: StartEmbedOptions = {}): Promise<HostBootResult> {
  const { parentOrigin, nonce } = opts.frame ?? readFrameParams()
  if (!parentOrigin || !nonce) throw new Error('Not embedded by the Snowflake Agents SDK (no parent origin or nonce).')
  const bridge = opts.bridge ?? new Bridge({ parentOrigin })
  setBridge(bridge)
  const [init, info] = await Promise.all([bridge.handshake(nonce), fetchSessionInfo(opts.fetchImpl)])
  applyInit(init, parentOrigin)
  setEmbedState(info)
  setDictationAllowed(getEmbedState().allowMicrophone)
  bridge.onPush((type, data) => handlePush(store, type, data))
  const agent = getEmbedState().agent
  return agent ? { initialAgentFqn: agent } : {}
}
