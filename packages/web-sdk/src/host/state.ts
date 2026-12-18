// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// What the embedding page and the edge told this frame at boot, plus the page's later pushes.
import { useSyncExternalStore } from 'react'
import { THEME_MODES, checkContext, normalizeAllowedActions, type InitData, type PageContext, type ThemeMode } from '@snowflake-agents/web-sdk/protocol'

export type EdgeAuthMode = 'embedder-jwt' | 'oidc' | 'keypair-service' | 'pat' | 'local-pat'

export interface EmbedState {
  /** Set by main.tsx before the first render. */
  parentOrigin: string
  /** The agent the page asked for; the server's allow-list still applies. */
  agent?: string
  mode: EdgeAuthMode
  perUserHistory: boolean
  allowedActions: string[]
  hasTokenProvider: boolean
  allowMicrophone: boolean
  theme: ThemeMode
  context: PageContext | null
  /** The server's WEB_SDK_ALLOW_PAGE_CONTEXT; off until /api/config says otherwise. */
  allowPageContext: boolean
}

const INITIAL: EmbedState = {
  parentOrigin: '',
  mode: 'embedder-jwt',
  perUserHistory: false,
  allowedActions: [],
  hasTokenProvider: false,
  allowMicrophone: false,
  theme: 'auto',
  context: null,
  allowPageContext: false,
}

let state: EmbedState = { ...INITIAL }
const listeners = new Set<() => void>()

export function getEmbedState(): EmbedState {
  return state
}

export function setEmbedState(patch: Partial<EmbedState>): void {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export function subscribeEmbedState(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useEmbedState<T>(select: (s: EmbedState) => T): T {
  return useSyncExternalStore(subscribeEmbedState, () => select(state))
}

export function isThemeMode(v: unknown): v is ThemeMode {
  return typeof v === 'string' && (THEME_MODES as readonly string[]).includes(v)
}

/** A context that fails the size and shape checks is dropped, not truncated. */
export function contextOrNull(v: unknown): PageContext | null {
  if (v === undefined || v === null) return null
  const checked = checkContext(v)
  return checked.ok ? checked.value : null
}

export function applyInit(init: InitData, parentOrigin: string): void {
  setEmbedState({
    parentOrigin,
    agent: typeof init.agent === 'string' && init.agent ? init.agent : undefined,
    allowedActions: normalizeAllowedActions(init.allowedActions),
    hasTokenProvider: init.hasTokenProvider === true,
    allowMicrophone: init.allowMicrophone === true,
    theme: isThemeMode(init.theme) ? init.theme : 'auto',
    context: contextOrNull(init.context),
  })
}

/** Test helper. */
export function resetEmbedState(): void {
  state = { ...INITIAL }
  listeners.clear()
}
