// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeBridge } from '../test/fakeBridge.js'
import { setBridge } from './bridge.js'
import { fetchSessionInfo, handlePush, startEmbed } from './embed.js'
import { webSdkHostAdapter } from './hostAdapter.js'
import { getEmbedState, resetEmbedState } from './state.js'

const PO = 'https://portal.example'
const frame = { parentOrigin: PO, nonce: 'a'.repeat(32) }
const info = (body: unknown, status = 200) => vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch

afterEach(() => {
  setBridge(null)
  resetEmbedState()
})

function controls() {
  return { setAgent: vi.fn(), newThread: vi.fn() }
}

describe('startEmbed', () => {
  it('refuses to boot outside an embedding page', async () => {
    await expect(startEmbed(controls(), { frame: { parentOrigin: null, nonce: null } })).rejects.toThrow('Not embedded')
  })

  it('shakes hands, applies InitData and the edge mode, and returns the agent', async () => {
    const { bridge } = fakeBridge({
      hello: () => ({ agent: 'DB.S.A', allowedActions: ['setFilter', 'bogus'], theme: 'dark', allowMicrophone: true, hasTokenProvider: true, context: { region: 'West' } }),
    })
    const r = await startEmbed(controls(), { frame, bridge, fetchImpl: info({ mode: 'embedder-jwt', perUserHistory: true }) })
    expect(r).toEqual({ initialAgentFqn: 'DB.S.A' })
    expect(getEmbedState()).toMatchObject({
      parentOrigin: PO, mode: 'embedder-jwt', perUserHistory: true, allowedActions: ['setFilter'], theme: 'dark', context: { region: 'West' },
    })
    expect(webSdkHostAdapter.dictationBlocked).toBe(false)
  })

  it('keeps dictation blocked and drops a bad theme without the page opting in', async () => {
    const { bridge } = fakeBridge({ hello: () => ({ theme: 'neon' }) })
    expect(await startEmbed(controls(), { frame, bridge, fetchImpl: info({ mode: 'pat' }) })).toEqual({})
    expect(getEmbedState()).toMatchObject({ theme: 'auto', allowedActions: [], perUserHistory: false })
    expect(webSdkHostAdapter.dictationBlocked).toBe(true)
  })

  it('wires page pushes to the store', async () => {
    const { bridge, push } = fakeBridge({ hello: () => ({}) })
    const c = controls()
    await startEmbed(c, { frame, bridge, fetchImpl: info({ mode: 'pat' }) })
    push('newThread')
    expect(c.newThread).toHaveBeenCalled()
  })
})

describe('fetchSessionInfo', () => {
  it('rejects an error status or an unknown mode', async () => {
    await expect(fetchSessionInfo(info({}, 500))).rejects.toThrow('HTTP 500')
    await expect(fetchSessionInfo(info({ mode: 'magic' }))).rejects.toThrow('no auth mode')
  })
})

describe('handlePush', () => {
  it('validates context, theme and agent', () => {
    const c = controls()
    handlePush(c, 'setContext', { region: 'East' })
    expect(getEmbedState().context).toEqual({ region: 'East' })
    handlePush(c, 'setContext', { deep: { a: { b: { c: { d: 1 } } } } })
    expect(getEmbedState().context).toBeNull()
    handlePush(c, 'setTheme', 'light')
    handlePush(c, 'setTheme', 'neon')
    expect(getEmbedState().theme).toBe('light')
    handlePush(c, 'setAgent', '')
    handlePush(c, 'setAgent', 'DB.S.B')
    expect(c.setAgent).toHaveBeenCalledTimes(1)
    expect(getEmbedState().agent).toBe('DB.S.B')
  })
})
