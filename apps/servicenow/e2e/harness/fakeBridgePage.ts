/**
 * A fake ServiceNow bridge page (x_<scope>_chat.do): a page at one origin that iframes the real SPA
 * at the edge origin and answers the bridge protocol over postMessage, pinning e.origin and e.source
 * like the real page. Every request is recorded on window.__bridgeCalls and, for 'action', on
 * window.__actions.
 */
export interface FakeInit {
  context: {
    table: string
    sysId: string
    number?: string
    displayValue?: string
    fields: Record<string, string | number | boolean | null>
  } | null
  user: { name?: string; locale?: string }
  settings: {
    agentFqn?: string
    allowWriteback: boolean
    writebackKinds: string[]
    updatableFields?: string[]
    createTables?: string[]
  }
  surface?: 'workspace' | 'portal'
  surfaceName?: string
  theme?: 'light' | 'dark'
}

export interface FakeBridgeConfig {
  init: FakeInit
  /** getJwt reply; `null` answers with an error. */
  jwt?: string | null
  /** Per action kind: error text to answer with instead of a summary. */
  actionErrors?: Record<string, string>
}

export const INCIDENT_SYS_ID = '0123456789abcdef0123456789abcdef'

export const DEFAULT_INIT: FakeInit = {
  context: {
    table: 'incident',
    sysId: INCIDENT_SYS_ID,
    number: 'INC0010001',
    displayValue: 'INC0010001',
    fields: { short_description: 'Email is down for the sales floor', priority: '1 - Critical', caller_id: null },
  },
  user: { name: 'Ada Agent', locale: 'en' },
  settings: {
    allowWriteback: true,
    writebackKinds: ['openRecord', 'openList', 'openUrl', 'addWorkNote', 'addComment', 'updateField', 'createRecord'],
    updatableFields: ['priority'],
    createTables: ['incident_task'],
  },
  surface: 'workspace',
  surfaceName: 'Service Operations Workspace',
}

export interface BridgeCall { type: string; origin: string; action?: Record<string, unknown> }

/** Runs inside the parent page. Reads window.__cfg; the SPA's origin comes from the iframe src. */
export function bridgeScript(): void {
  const w = window as unknown as {
    __cfg: FakeBridgeConfig
    __bridgeCalls: BridgeCall[]
    __actions: Array<Record<string, unknown>>
    __rejected: number
  }
  w.__bridgeCalls = []
  w.__actions = []
  w.__rejected = 0
  const frame = document.getElementById('spa') as HTMLIFrameElement
  const spaOrigin = new URL(frame.src).origin
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== spaOrigin || e.source !== frame.contentWindow) { w.__rejected++; return }
    const m = e.data as { src?: string; id?: string; type?: string; action?: Record<string, unknown> } | null
    if (!m || m.src !== 'snowflake-agents' || typeof m.id !== 'string') return
    w.__bridgeCalls.push({ type: String(m.type), origin: e.origin, ...(m.action ? { action: m.action } : {}) })
    const reply = (ok: boolean, data?: unknown, error?: string) =>
      (e.source as Window).postMessage({ src: 'snowflake-agents', id: m.id, ok, ...(ok ? { data } : { error }) }, e.origin)
    if (m.type === 'init') return reply(true, w.__cfg.init)
    if (m.type === 'getJwt') {
      return w.__cfg.jwt ? reply(true, { jwt: w.__cfg.jwt, expiresIn: 300 }) : reply(false, undefined, 'No JWT provider configured')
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
