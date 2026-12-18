/**
 * A fake LWC parent: a page at one origin that iframes the real SPA at another and answers the
 * bridge protocol over postMessage, pinning e.origin and e.source like the real component. Every
 * request is recorded on window.__bridgeCalls and, for 'action', on window.__actions.
 */
export interface FakeInit {
  context: { objectApiName: string; recordId: string; recordName?: string; fields: Record<string, string | number | boolean | null> } | null
  user: { name?: string; locale?: string }
  settings: { agentFqn?: string; allowWriteback: boolean; writebackKinds: string[] }
}

export interface FakeParentConfig {
  init: FakeInit
  /** getJwt reply; `null` answers with an error. */
  jwt?: string | null
  /** Per action kind: error text to answer with instead of a summary. */
  actionErrors?: Record<string, string>
}

export const DEFAULT_INIT: FakeInit = {
  context: {
    objectApiName: 'Account',
    recordId: '001000000000001AAA',
    recordName: 'Acme Corp',
    fields: { Name: 'Acme Corp', Industry: 'Retail', Rating: 'Warm', AnnualRevenue: 1200000, Description: null },
  },
  user: { name: 'Ada Admin', locale: 'en-US' },
  settings: { allowWriteback: true, writebackKinds: ['navigateToRecord', 'navigateToList', 'openUrl', 'updateField', 'createTask'] },
}

export interface BridgeCall { type: string; origin: string; action?: Record<string, unknown> }

/** Runs inside the parent page. Reads window.__cfg and the iframe's expected origin from data attributes. */
export function parentScript(): void {
  const w = window as unknown as {
    __cfg: FakeParentConfig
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
      return w.__cfg.jwt ? reply(true, { jwt: w.__cfg.jwt, expiresIn: 900 }) : reply(false, undefined, 'No token')
    }
    if (m.type === 'action') {
      const kind = String(m.action?.action)
      w.__actions.push(m.action ?? {})
      const err = w.__cfg.actionErrors?.[kind]
      return err ? reply(false, undefined, err) : reply(true, { summary: `Did ${kind}.` })
    }
    reply(false, undefined, 'Unsupported')
  })
}
