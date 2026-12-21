// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { EMBED_SNIPPET } from './snippet.js'

describe('EMBED_SNIPPET', () => {
  it('imports the React component from the published package', () => {
    expect(EMBED_SNIPPET).toContain("from '@snowflake-agents/web-sdk/react'")
    expect(EMBED_SNIPPET).toContain('<SnowflakeAgentChat')
  })

  it('shows every prop a basic embed needs', () => {
    for (const prop of ['edgeUrl', 'agent', 'getToken', 'context', 'allowedActions', 'onAction']) {
      expect(EMBED_SNIPPET).toMatch(new RegExp(`\\b${prop}=`))
    }
  })

  it('carries no value from this demo', () => {
    for (const demo of ['AGENTS_WEBSDK', '/dev/token', 'SUPERSTORE', 'workers.dev', 'localhost']) {
      expect(EMBED_SNIPPET).not.toContain(demo)
    }
  })
})
