// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import type { HostStorage } from './storage.js'
import type { ReactNode } from 'react'

// The seam between chat-core's api/* modules and each host's relay. Set once at app boot
// (before any component renders), then read by every fetch call — deliberately outside
// React, so no React context is needed to reach it.
/**
 * Which host embeds this app. Deliberately an open string rather than a closed union:
 * onboarding a new host (another embedding surface) should not require
 * editing a type in this package. Known value today: 'teams' (packages/tab).
 *
 * Consumers must therefore treat an unrecognized value the same as an absent one; behaviour
 * switches are explicit adapter flags (e.g. `dictationBlocked`), never platform-name checks.
 */
export type HostPlatform = string

/** A fenced markdown block handed to `HostAdapter.renderMessageExtension`. */
export interface MessageExtensionBlock {
  language: string
  text: string
  streaming?: boolean
  /** Live-answer id; absent for history, forks and anything that must not auto-run. */
  autoApplyScope?: string
}

export interface HostAdapter {
  /** Trailing slash stripped by the implementation, so `${baseUrl()}/api/...` can't double up. */
  baseUrl(): string
  /** Headers for a relay call. `token` is the caller's Snowflake/session token, if any. */
  headers(token?: string, extra?: Record<string, string>): Record<string, string>
  /**
   * Which host embeds this app. Optional so existing bare test mocks (e.g. test-setup.ts)
   * don't need updating. Used only as a telemetry dimension.
   */
  platform?: HostPlatform
  /**
   * True when the host renders this app in a third-party cross-origin iframe (Teams, Tableau),
   * where Chrome blocks the network-backed Web Speech API - dictation is then hidden rather than
   * left in with a broken button. See hooks/useVoiceDictation.ts.
   */
  dictationBlocked?: boolean
  /**
   * Host-facing product name shown in copy-as-markdown and other in-app attribution.
   * Optional so existing bare test mocks don't need updating — callers fall back to
   * the family name "Snowflake Agents Embed" when this is absent.
   */
  productName?: string
  /**
   * Fire-and-forget operational telemetry (time-to-first-token, duration, abort, error class -
   * not Datadog RUM). Optional: a host that doesn't implement it just gets no telemetry, not a
   * crash. Never awaited by callers and must never throw or block on its own account.
   */
  telemetry?(token: string | undefined, event: string, fields?: Record<string, unknown>): void
  /**
   * Called when a relay request is rejected as unauthenticated (401/403). Return a
   * fresh token to retry once, or null to surface the session-expired error. Optional:
   * a host that cannot re-exchange leaves this unset and the existing error copy
   * stands. Teams re-exchanges via Entra OBO.
   */
  onUnauthorized?(): Promise<string | null>
  /**
   * Open an https URL outside this SPA (MCP connector OAuth, etc.). Optional: a host
   * that does not implement it falls back to `window.open`.
   */
  openExternalUrl?(url: string): void
  /**
   * Render a host-specific fenced markdown block (e.g. Tableau `tableau-action`).
   * Return a node to replace the fence, or null to fall through to default code rendering.
   * Optional so Teams and tests stay unchanged.
   *
   * `autoApplyScope` is set only for an answer that streamed live in this page session (the
   * turn id). An extension must never run an action without a click when it is absent: the
   * block then comes from thread history or a forked branch. Reasoning text never reaches here.
   */
  renderMessageExtension?(block: MessageExtensionBlock): ReactNode | null
  /**
   * Key-value storage for persisted UI state (chat store, thread agents, ceiling cache),
   * used for both the local and session scopes. Optional: absent means the browser's
   * localStorage/sessionStorage, falling back to memory where those are unavailable
   * (e.g. a sandboxed visual iframe).
   */
  storage?: HostStorage
}

let adapter: HostAdapter | null = null

export function setHostAdapter(next: HostAdapter): void {
  adapter = next
}

export function getHostAdapter(): HostAdapter {
  if (!adapter) {
    throw new Error('HostAdapter not initialized — call setHostAdapter() before making API calls')
  }
  return adapter
}

/** Like getHostAdapter, but returns null before setHostAdapter — used by optional UI seams. */
export function getHostAdapterOrNull(): HostAdapter | null {
  return adapter
}

/** Test helper: return the module to its pre-init state. */
export function resetHostAdapter(): void {
  adapter = null
}
