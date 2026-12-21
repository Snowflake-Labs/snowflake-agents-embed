// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest'
import { agentRunRequest, cortexThreadsUrl, createThreadRequest, threadIdFrom } from './cortex-client.js'

const cred = { token: 'tok', tokenType: 'OAUTH' } as const

describe('cortexThreadsUrl', () => {
  it('builds the threads collection URL', () => {
    expect(cortexThreadsUrl('acme-x1')).toBe('https://acme-x1.snowflakecomputing.com/api/v2/cortex/threads')
  })
})

describe('createThreadRequest', () => {
  it('posts origin_application and omits thread_name when absent', () => {
    const init = createThreadRequest(cred, 'my-host')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ origin_application: 'my-host' })
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('includes thread_name when given', () => {
    const init = createThreadRequest(cred, 'my-host', 'Q3')
    expect(JSON.parse(init.body as string)).toEqual({ origin_application: 'my-host', thread_name: 'Q3' })
  })
})

describe('threadIdFrom', () => {
  it.each([
    [{ thread_id: 42 }, 42],
    [{ id: '7' }, 7],
    [{ thread_id: 0 }, undefined],
    [{ thread_id: 'x' }, undefined],
    [{}, undefined],
    [null, undefined],
  ])('%j -> %s', (data, want) => {
    expect(threadIdFrom(data)).toBe(want)
  })
})

describe('agentRunRequest', () => {
  it('streams the run with an SSE accept and forces stream:true', () => {
    const { url, init } = agentRunRequest('acme', { database: 'D', schema: 'S', name: 'A' }, cred, { messages: [], stream: false })
    expect(url).toBe('https://acme.snowflakecomputing.com/api/v2/databases/D/schemas/S/agents/A:run')
    expect((init.headers as Record<string, string>).Accept).toBe('text/event-stream')
    expect(JSON.parse(init.body as string)).toEqual({ messages: [], stream: true })
  })
})
