// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest'
import { useChatStore } from '../store/chatStore.js'
import { selectAgent, startNewThread } from './threadControls.js'

describe('threadControls', () => {
  beforeEach(() => {
    useChatStore.setState({ activeAgentFqn: '', openThreads: {}, activeThreadTempId: null })
  })

  it('selectAgent sets the active agent', () => {
    selectAgent('DB.SCH.A')
    expect(useChatStore.getState().activeAgentFqn).toBe('DB.SCH.A')
  })

  it('startNewThread opens a thread for the active agent', () => {
    selectAgent('DB.SCH.A')
    startNewThread()
    const s = useChatStore.getState()
    expect(s.activeThreadTempId).not.toBeNull()
    expect(s.openThreads[s.activeThreadTempId!]?.agentFqn).toBe('DB.SCH.A')
  })
})
