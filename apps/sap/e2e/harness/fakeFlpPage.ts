/**
 * A fake Fiori launchpad shell page: a page at one origin that iframes the real SPA at the edge origin and
 * answers the bridge protocol over postMessage, pinning e.origin and e.source like the real Bridge.js.
 * Every request is recorded on window.__bridgeCalls and, for 'action', on window.__actions. The test can
 * push a `contextChanged` message with window.__push(init), as the shell plugin does on app navigation.
 */
export interface FakeInit {
  context: {
    semanticObject: string
    key?: string
    displayValue?: string
    fields: Record<string, string | number | boolean | null>
  } | null
  user: { name?: string; locale?: string }
  settings: {
    agentFqn?: string
    allowWriteback: boolean
    writebackKinds: string[]
    updatableFields?: string[]
    createObjects?: string[]
  }
  surface?: 'flp' | 'object-page' | 'workzone' | 'gui'
  surfaceName?: string
  system?: string
  app?: string
  theme?: 'light' | 'dark'
}

export interface FakeBridgeConfig {
  init: FakeInit
  /** getJwt reply; `null` answers with an error. */
  jwt?: string | null
  /** Per action kind: error text to answer with instead of a summary. */
  actionErrors?: Record<string, string>
}

export const SALES_ORDER = '4500000123'

export const ALL_FAKE_KINDS = ['openApp', 'openUrl', 'setFilter', 'addNote', 'updateField', 'createDraft']

export const DEFAULT_INIT: FakeInit = {
  context: {
    semanticObject: 'SalesOrder',
    key: SALES_ORDER,
    displayValue: SALES_ORDER,
    fields: { SoldToParty: '1000', PurchaseOrderByCustomer: 'PO-77', OverallSDProcessStatus: null },
  },
  user: { name: 'Ada Agent', locale: 'en' },
  settings: {
    allowWriteback: true,
    writebackKinds: ALL_FAKE_KINDS,
    updatableFields: ['PurchaseOrderByCustomer'],
    createObjects: ['PurchaseRequisition'],
  },
  surface: 'flp',
  surfaceName: 'Fiori launchpad',
  system: 'S4H/100',
  app: 'SalesOrder-manage',
}

export interface BridgeCall { type: string; origin: string; action?: Record<string, unknown> }

/** Runs inside the parent page. Reads window.__cfg; the SPA's origin comes from the iframe src. */
export function bridgeScript(): void {
  const w = window as unknown as {
    __cfg: FakeBridgeConfig
    __bridgeCalls: BridgeCall[]
    __actions: Array<Record<string, unknown>>
    __rejected: number
    __push: (init: unknown) => void
  }
  w.__bridgeCalls = []
  w.__actions = []
  w.__rejected = 0
  const frame = document.getElementById('spa') as HTMLIFrameElement
  const spaOrigin = new URL(frame.src).origin
  w.__push = (init) => frame.contentWindow?.postMessage({ src: 'snowflake-agents', v: 1, type: 'contextChanged', data: init }, spaOrigin)
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== spaOrigin || e.source !== frame.contentWindow) { w.__rejected++; return }
    const m = e.data as { src?: string; id?: string; type?: string; action?: Record<string, unknown> } | null
    if (!m || m.src !== 'snowflake-agents' || typeof m.id !== 'string') return
    w.__bridgeCalls.push({ type: String(m.type), origin: e.origin, ...(m.action ? { action: m.action } : {}) })
    const reply = (ok: boolean, data?: unknown, error?: string) =>
      (e.source as Window).postMessage({ src: 'snowflake-agents', id: m.id, ok, ...(ok ? { data } : { error }) }, e.origin)
    if (m.type === 'init') return reply(true, w.__cfg.init)
    if (m.type === 'getJwt') {
      return w.__cfg.jwt ? reply(true, { jwt: w.__cfg.jwt, expiresIn: 120 }) : reply(false, undefined, 'No signing key is configured')
    }
    if (m.type === 'action') {
      const kind = String(m.action?.action)
      w.__actions.push(m.action ?? {})
      const err = w.__cfg.actionErrors?.[kind]
      return err ? reply(false, undefined, err) : reply(true, { summary: `Did ${kind}.` })
    }
    reply(false, undefined, 'Unsupported request')
  })
}
