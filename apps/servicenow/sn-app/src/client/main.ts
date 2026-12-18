// Copyright 2026 Snowflake Inc.
// SPDX-License-Identifier: Apache-2.0
// The Snowflake Agents bridge page (x_sfagents_chat.do). It runs on the instance origin inside a UI
// Builder iFrame or the portal widget, frames <edge>/embed/, and answers the chat's postMessage
// requests: init (record context), getJwt (a ServiceNow-signed JWT) and action (write-back). Only
// the framed edge window and origin are answered; nothing is ever posted to '*'.
import { edgeOrigin, effectiveSettings, navigationUrl, readSettings, type InstanceConfig } from './settings'
import './bridge.css'

const SRC = 'snowflake-agents'
const WRITE_KINDS = ['addWorkNote', 'addComment', 'updateField', 'createRecord']

declare global {
  interface Window { g_ck?: string }
}

const scope = location.pathname.replace(/^\//, '').replace(/_chat\.do$/, '')
const api = `/api/${scope}/agents`
// Same origin as the Workspace that frames this page, so its URL names the open record.
function parentPath(): string {
  try {
    return window.top && window.top !== window ? window.top.location.pathname : ''
  } catch {
    return ''
  }
}
const page = readSettings(location.search, parentPath())

function status(text: string): void {
  const el = document.getElementById('sfa-status')
  if (el) el.textContent = text
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${api}${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserToken': window.g_ck ?? '' },
  })
  const body = (await res.json().catch(() => ({}))) as { result?: unknown; error?: unknown }
  // Scripted REST wraps the body in { result }; errors carry { error: { message } } or our { error }.
  const result = (body.result ?? body) as T & { error?: unknown }
  if (!res.ok) {
    const err = result?.error ?? body.error
    const message = typeof err === 'string' ? err : (err as { message?: string })?.message
    throw new Error(message || `ServiceNow answered ${res.status}`)
  }
  return result
}

async function start(): Promise<void> {
  let cfg: InstanceConfig
  try {
    cfg = await call<InstanceConfig>('/config')
  } catch (e) {
    status(`Snowflake Agents is not available: ${(e as Error).message}`)
    return
  }
  const edge = edgeOrigin(cfg.edgeUrl)
  if (!edge) {
    status('Snowflake Agents is not configured yet: ask an admin to set x_sfagents.edge_url.')
    return
  }
  const settings = effectiveSettings(page, cfg)
  const frame = document.createElement('iframe')
  frame.className = 'sfa-frame'
  frame.title = 'Snowflake Agents'
  frame.allow = 'clipboard-write'
  frame.src = `${edge}/embed/?inst=${encodeURIComponent(location.origin)}`
  const root = document.getElementById('sfa-root') as HTMLElement
  root.replaceChildren(frame)

  const reply = (id: string, ok: boolean, payload: { data?: unknown; error?: string }) =>
    frame.contentWindow?.postMessage({ src: SRC, id, ok, ...payload }, edge)

  async function answer(msg: { type?: string; action?: Record<string, unknown> }): Promise<unknown> {
    if (msg.type === 'init') {
      const context = cfg.allowRecordContext && page.table && page.sysId
        ? (await call<{ context: unknown }>(`/context?table=${page.table}&sys_id=${page.sysId}&fields=${page.fields.join(',')}`)).context
        : null
      return { context, user: cfg.user, settings, surface: page.surface, surfaceName: page.surfaceName, ...(page.theme ? { theme: page.theme } : {}) }
    }
    if (msg.type === 'getJwt') return call('/jwt', { method: 'POST', body: '{}' })
    if (msg.type === 'action' && msg.action) return act(msg.action)
    throw new Error('Unsupported request')
  }

  async function act(action: Record<string, unknown>): Promise<{ summary: string }> {
    const kind = String(action.action ?? '')
    if (!settings.writebackKinds.includes(kind)) throw new Error('This action is not enabled here.')
    if (kind === 'openUrl') {
      const url = new URL(String(action.url ?? ''))
      if (url.protocol !== 'https:') throw new Error('Only https links can be opened.')
      window.open(url.toString(), '_blank', 'noopener')
      return { summary: `Opened ${url.hostname}` }
    }
    if (!WRITE_KINDS.includes(kind)) {
      const target = navigationUrl(action, page)
      if (!target) throw new Error('Invalid navigation target.')
      window.top!.location.assign(target)
      return { summary: kind === 'openRecord' ? 'Opening the record' : 'Opening the list' }
    }
    return call<{ summary: string }>('/action', { method: 'POST', body: JSON.stringify(action) })
  }

  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== edge || ev.source !== frame.contentWindow) return
    const msg = ev.data as { src?: unknown; id?: unknown; type?: string; action?: Record<string, unknown> } | null
    if (!msg || typeof msg !== 'object' || msg.src !== SRC || typeof msg.id !== 'string') return
    const id = msg.id
    answer(msg).then(
      (data) => reply(id, true, { data }),
      (err: unknown) => reply(id, false, { error: err instanceof Error ? err.message : 'Request failed' }),
    )
  })
}

void start()
