// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
// The shared UI5 bridge (apps/sap/abap/ui5/webapp/Bridge.js, copied into the Work Zone plugin and card) loaded as UI5 would,
// against a stub window. Covers the ICF mode the launchpad uses and the Work Zone mode (no ICF, handoff token).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const EDGE = 'https://edge.example'
type Listener = (e: { origin: string; source: unknown; data: unknown }) => void
interface BridgeInstance { destroy(): void; pushContext(): Promise<void> }
type BridgeCtor = new (opts: Record<string, unknown>) => BridgeInstance

let listener: Listener | null = null
let Bridge: BridgeCtor
const source = { postMessage: vi.fn() }
const frame = { contentWindow: source }
const fetchMock = vi.fn()

function load(): BridgeCtor {
  const file = resolve(process.cwd(), '../../apps/sap/abap/ui5/webapp/Bridge.js')
  const src = readFileSync(file, 'utf8')
  let out: BridgeCtor | undefined
  const sap = { ui: { define: (_deps: string[], factory: () => BridgeCtor) => { out = factory() } } }
  new Function('sap', 'window', 'fetch', src)(
    sap,
    {
      addEventListener: (_t: string, l: Listener) => { listener = l },
      removeEventListener: () => { listener = null },
      crypto: { getRandomValues: (a: Uint8Array) => a.fill(7) },
    },
    fetchMock,
  )
  return out!
}

const send = (data: unknown, over: Partial<{ origin: string; source: unknown }> = {}) =>
  listener!({ origin: over.origin ?? EDGE, source: over.source ?? source, data })
const settle = () => new Promise((r) => setTimeout(r, 0))
const reply = () => source.postMessage.mock.calls.at(-1)?.[0] as { ok: boolean; data?: Record<string, unknown>; error?: string; id: string }

beforeEach(() => {
  fetchMock.mockReset()
  source.postMessage.mockReset()
  Bridge = load()
})
afterEach(() => { listener = null })

const msg = (type: string, extra: Record<string, unknown> = {}) => ({ src: 'snowflake-agents', v: 1, id: 'm1', type, ...extra })
const make = (extra: Record<string, unknown> = {}) =>
  new Bridge({ frame, edgeOrigin: EDGE, icfBase: '/sap/bc/zsfagents', getContext: async () => ({ surface: 'flp', context: { semanticObject: 'SalesOrder', key: '4500000123' } }), navigation: {}, ...extra })

describe('ICF mode (launchpad)', () => {
  it('asks ICF for the JWT and the context', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const body = url.endsWith('/jwt') ? { token: 'abap.jwt.x', expiresIn: 120 } : url.endsWith('/config')
        ? { user: { id: 'ALICE' }, system: 'S4H/100', csrf: 'c', settings: { allowWriteback: true, writebackKinds: ['openApp'] } }
        : { semanticObject: 'SalesOrder', key: '4500000123', fields: { SoldToParty: '1000' } }
      return { ok: true, json: async () => body }
    })
    make()
    send(msg('getJwt'))
    await settle()
    expect(reply()).toMatchObject({ ok: true, data: { jwt: 'abap.jwt.x', expiresIn: 120 } })
    send(msg('init'))
    await settle()
    expect(reply().data).toMatchObject({ context: { fields: { SoldToParty: '1000' } }, system: 'S4H/100' })
  })
})

describe('Work Zone mode (static config, handoff token)', () => {
  const staticConfig = { user: {}, system: 'SAP Build Work Zone', settings: { allowWriteback: true, writebackKinds: ['openApp', 'openUrl', 'setFilter'] } }

  it('never calls ICF: init uses the fixed settings and getJwt uses the handoff', async () => {
    const getToken = vi.fn(async () => ({ token: 'handoff.a.b.c.d', expiresIn: 60 }))
    make({ staticConfig, getToken, allowedKinds: ['openApp', 'openUrl', 'setFilter'] })
    send(msg('init'))
    await settle()
    expect(reply().data).toMatchObject({ system: 'SAP Build Work Zone', settings: { allowWriteback: true, writebackKinds: ['openApp', 'openUrl', 'setFilter'] }, context: { semanticObject: 'SalesOrder', key: '4500000123', fields: {} } })
    send(msg('getJwt'))
    await settle()
    expect(reply()).toMatchObject({ ok: true, data: { jwt: 'handoff.a.b.c.d', expiresIn: 60 } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('passes a sign-in failure to the SPA', async () => {
    make({ staticConfig, getToken: async () => { throw new Error('Sign-in failed (HTTP 403)') } })
    send(msg('getJwt'))
    await settle()
    expect(reply()).toMatchObject({ ok: false, error: 'Sign-in failed (HTTP 403)' })
  })
  it('refuses a write: only navigation kinds exist on this surface', async () => {
    make({ staticConfig, getToken: async () => ({ token: 't', expiresIn: 1 }), allowedKinds: ['openApp'] })
    send(msg('action', { action: { action: 'addNote', text: 'x' } }))
    await settle()
    expect(reply()).toMatchObject({ ok: false, error: 'This action is turned off on this system' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('pinning', () => {
  it('ignores messages from another origin or another window', async () => {
    make({ staticConfig: { user: {}, settings: {} }, getToken: async () => ({ token: 't', expiresIn: 1 }) })
    send(msg('getJwt'), { origin: 'https://evil.example' })
    send(msg('getJwt'), { source: { postMessage: vi.fn() } })
    await settle()
    expect(source.postMessage).not.toHaveBeenCalled()
  })
})
