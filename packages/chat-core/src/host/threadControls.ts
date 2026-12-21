// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// Store actions a host may drive from outside React (e.g. an embedding page's push), without
// importing the store, which is not a host seam.
import { useChatStore } from '../store/chatStore.js'

/** Switches the active agent; an empty thread is retargeted, otherwise a new chat starts. */
export function selectAgent(fqn: string): void {
  useChatStore.getState().setActiveAgent(fqn)
}

/** Starts a new chat with the current agent, like the New chat button. */
export function startNewThread(): void {
  const s = useChatStore.getState()
  s.newThread(s.activeAgentFqn)
}
